// AUTH_KEY is expected to be injected by the server when serving this file,
// or set via a global (e.g. window.AUTH_KEY) before this script loads.
const AUTH_KEY = (typeof window !== 'undefined' && window.AUTH_KEY) || '';

// Helper function for authenticated API calls
function fetchWithAuth(url, options = {}) {
    const headers = {
        'auth-key': AUTH_KEY,
        ...(options.headers || {})
    };
    
    return fetch(url, {
        ...options,
        headers
    });
}

// Get image blob URL with authentication
async function getImageUrl(filename) {
    try {
        const response = await fetchWithAuth(`/api/image/${filename}`);
        if (!response.ok) throw new Error('Failed to load image');
        
        const blob = await response.blob();
        return URL.createObjectURL(blob);
    } catch (error) {
        console.error('Error loading image:', error);
        return '/placeholder-image.png'; // Fallback image
    }
}

async function getQuestionCount() {
  try {
    const response = await fetchWithAuth('/api/questionCount');
    if (!response.ok) throw new Error('Failed to get question count');
    
    const data = await response.json();
    return data.count || 0;
  } catch (error) {
    console.error('Error getting question count:', error);
    return 0;
  }
}

async function getUsedImageHashes() {
  try {
    const response = await fetchWithAuth('/api/usedImageHashes');
    if (!response.ok) throw new Error('Failed to get used image hashes');
    
    const data = await response.json();
    return new Set(data.hashes || []);
  } catch (error) {
    console.error('Error getting used image hashes:', error);
    return new Set();
  }
}

async function getFlashcardsForUse(mode, count) {
  try {
    const response = await fetchWithAuth(`/api/use?mode=${mode}&count=${count}`);
    if (!response.ok) throw new Error('Failed to fetch questions');
    return await response.json();
  } catch (error) {
    console.error('Error fetching questions:', error);
    throw error;
  }
}

document.addEventListener('alpine:init', () => {
    Alpine.data('appState', () => ({
        mode: 'manage',
        images: [],
        isLoading: true,

        // Drag and drop variables
    activeDropZone: null,
    draggedImage: null,
    
    // Card variables
    cardText: null,
    cardTextImage: null,
    cardTextImagePath: null,  
    cardImage: null,
    cardImagePath: null,      
    cardAnswer: null,
    isProcessing: false,
    showImageModal: false,
    
    // Save status
    isSaving: false,          
    saveMessage: '',

    questionCount: 0,
    sessionSize: 25, 

    inFlashcardSession: false,
    flashcards: [],
    currentCardIndex: 0,
    showingAnswer: false,
    isLoadingQuestions: false,
    touchStartX: null,
    touchStartY: null,

    selectedRanges: [],

    // quick mode, track user answers and correct count
    truthmode: true, // true for 〇/× mode, false for True/False
    userAnswers: [],       // To track user answers for each question
    correctCount: 0,  

    // highlights
    aiHighlightsLoading: false,
    
    // Initialize the application
    init() {
        getQuestionCount().then(count => { this.questionCount = count; });

        // Load images when in manage mode
        if (this.mode === 'manage') {
            this.loadImages();
        }
        
    },
    



    //////
    /// hide image functionality
    //////

    hiddenImages: new Set(),
    
    // Modify saveFlashcard to update images locally without reloading
    async saveFlashcard() {
      if (!this.cardText) {
        this.saveMessage = 'Question text is required';
        setTimeout(() => this.saveMessage = '', 3000);
        return;
      }
      
      this.isSaving = true;
      this.saveMessage = 'Saving flashcard...';
      
      try {
        const response = await fetchWithAuth('/api/saveFlashcard', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            textCard: {
              text: this.cardText,
              imagePath: this.cardTextImagePath
            },
            imageCard: this.cardImagePath ? {
              imagePath: this.cardImagePath
            } : null,
            answer: this.cardAnswer
          })
        });
        
        const result = await response.json();
        
        if (response.ok) {
            this.saveMessage = 'Flashcard saved successfully!';
            
            const self = this;
            
            setTimeout(() => {
                getQuestionCount().then(count => {
                self.questionCount = count;
                
                // Update the used status of the images locally
                if (self.cardTextImagePath) {
                    self.updateImageUsed(self.cardTextImagePath);
                }
                
                if (self.cardImagePath) {
                    self.updateImageUsed(self.cardImagePath);
                }
                
                // Re-sort the images to move used ones to the end
                self.sortImages();
                
                // Clear the form
                self.clearAllCards();
                self.saveMessage = '';
                });
            }, 2000);
        } else {
          this.saveMessage = `Error: ${result.error || 'Failed to save flashcard'}`;
          setTimeout(() => this.saveMessage = '', 3000);
        }
      } catch (error) {
        console.error('Error saving flashcard:', error);
        this.saveMessage = 'Error saving flashcard. Please try again.';
        setTimeout(() => this.saveMessage = '', 3000);
      } finally {
        this.isSaving = false;
      }
    },
    
    // Add new method to update image used status
    updateImageUsed(imagePath) {
        const imageIndex = this.images.findIndex(img => img.path === imagePath);
        if (imageIndex !== -1) {
            // Create a new image object with updated isUsed status to ensure reactivity
            const updatedImages = [...this.images];
            updatedImages[imageIndex] = {
            ...updatedImages[imageIndex],
            isUsed: true
            };
            
            // Replace the entire images array to ensure Alpine.js reactivity
            this.images = updatedImages;
        }
    },
    
    // Add new method to sort images
    sortImages() {
      this.images.sort((a, b) => {
        // First check if either image is hidden
        if (this.hiddenImages.has(a.path) && !this.hiddenImages.has(b.path)) return 1;
        if (!this.hiddenImages.has(a.path) && this.hiddenImages.has(b.path)) return -1;
        
        // Then check the used status
        if (a.isUsed && !b.isUsed) return 1;
        if (!a.isUsed && b.isUsed) return -1;
        
        // If both have the same status, sort alphabetically
        return a.path.localeCompare(b.path);
      });
    },
    
    // Add method to hide image
    hideImage(imagePath, event) {
      // Stop the event from triggering drag
      event.stopPropagation();
      
      // Add to hidden images
      this.hiddenImages.add(imagePath);
      
      // Re-sort to move hidden images to the end
      this.sortImages();
    },
    
    // Show all hidden images
    showAllHiddenImages() {
      this.hiddenImages.clear();
      this.sortImages();
    },


    // Clear all card data
    clearAllCards() {
        this.cardText = null;
        this.cardTextImage = null;
        this.cardTextImagePath = null; // Also clear the path
        this.cardImage = null;
        this.cardImagePath = null;     // Also clear the path
        this.cardAnswer = null;
        this.showImageModal = false;   // Ensure any open modal is closed
    },
    
    // Switch between modes
    setMode(newMode) {
        this.mode = newMode;
        if (newMode === 'manage') {
            this.loadImages();
        }
    },
    
    // Load images from the server with authentication
    async loadImages() {
        this.isLoading = true;
        
        try {
            // Get used image hashes first
            const usedHashes = await getUsedImageHashes();
            
            const response = await fetchWithAuth('/api/images');
            if (!response.ok) throw new Error('Network response was not ok');
            
            const data = await response.json();
            
            // Process images and attach URLs and usage status
            const imagePromises = (data.images || []).map(async (image) => {
            // Generate authenticated URLs for each image
            const url = await getImageUrl(image.path);
            
            // Get image hash to check if used
            const hashResponse = await fetchWithAuth(`/api/imageHash/${image.path}`);
            let isUsed = false;
            let md5 = '';
            
            if (hashResponse.ok) {
                const hashData = await hashResponse.json();
                md5 = hashData.hash;
                isUsed = usedHashes.has(md5);
            }
            
            return { 
                ...image, 
                url, 
                md5, 
                isUsed 
            };
            });
            
            let processedImages = await Promise.all(imagePromises);
            
            // Sort images: unused first, then used (putting used at the end)
            processedImages.sort((a, b) => {
            if (a.isUsed && !b.isUsed) return 1;  // a is used, b is not, so a goes after b
            if (!a.isUsed && b.isUsed) return -1; // a is not used, b is used, so a goes before b
            return a.path.localeCompare(b.path);  // Both are the same status, sort alphabetically
            });
            
            this.images = processedImages;
            this.isLoading = false;
        } catch (error) {
            console.error('Error loading images:', error);
            this.isLoading = false;
        }
    },
    
    // Drag events
    dragStart(event, image) {
      // Don't allow dragging used images
      if (image.isUsed) {
        event.preventDefault();
        return;
      }
      
      this.draggedImage = image;
      event.dataTransfer.setData('text/plain', image.path);
      event.dataTransfer.effectAllowed = 'copy';
    },
    
    dragEnd() {
        // Reset drag state
        setTimeout(() => {
            this.activeDropZone = null;
        }, 100);
    },
    
    // Handle drop events
    async handleDrop(event, zone) {
        event.preventDefault();
        this.activeDropZone = null;
        
        if (!this.draggedImage) return;
        
        if (zone === 'text') {
            // Store the image for display in the text card
            this.cardTextImage = this.draggedImage.url;
            this.cardTextImagePath = this.draggedImage.path;  // Store the path
            // Process image with AI to extract text
            this.processImageText(this.draggedImage);
        } else if (zone === 'image') {
            // Display the image directly
            this.cardImage = this.draggedImage.url;
            this.cardImagePath = this.draggedImage.path;  // Store the path
        }
    },
    
    // Process image with OpenAI to extract text and answer
    async processImageText(image) {
        this.isProcessing = true;
        this.cardText = null; // Clear existing text while processing
        
        try {
            const response = await fetchWithAuth('/api/processImage', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    imagePath: image.path
                })
            });
            
            if (!response.ok) throw new Error('Failed to process image');
            
            const result = await response.json();
            
            // Update card with extracted information
            this.cardText = result.text || '';
            
            // Update answer if provided
            if (result.answer !== undefined) {
                // For Japanese 〇 and × answers
                if (result.answer === '〇' || result.answer === true) {
                    this.cardAnswer = true;
                } else if (result.answer === '×' || result.answer === false) {
                    this.cardAnswer = false;
                }
            }
            
        } catch (error) {
            console.error('Error processing image:', error);
            // Provide error feedback to user
            this.cardText = 'Error processing image. Please try again.';
        } finally {
            this.isProcessing = false;
        }
    },



    ///////
    //// USE mode
    ///////

    async startSession(mode) {
      this.isLoadingQuestions = true;
      
      try {
        // Use sessionSize instead of questionCount for API request
        const count = parseInt(this.sessionSize) || 5; 
        console.log(`Requesting ${count} questions in ${mode} mode`);
        
        const data = await getFlashcardsForUse(mode, count);
        console.log(`Received ${data.questions.length} questions`);
        
        if (data.questions && data.questions.length > 0) {
          this.flashcards = data.questions;
          this.currentCardIndex = 0;
          this.showingAnswer = false;
          this.inFlashcardSession = true;
          this.userAnswers = []; // Reset user answers
          this.correctCount = 0; // Reset correct count
          
          // Focus the element to enable keyboard events
          setTimeout(() => {
            if (this.$refs.flashcard) {
              this.$refs.flashcard.focus();
            }
          }, 100);
        } else {
          alert('No questions available. Please create some flashcards first.');
        }
      } catch (error) {
        console.error('Failed to load questions:', error);
        alert('Error loading questions. Please try again.');
      } finally {
        this.isLoadingQuestions = false;
      }
    },
    
    endSession() {
      this.clearHighlights(); // Clear highlights before ending session
      this.inFlashcardSession = false;
      this.flashcards = [];
    },
    
    get currentCard() {
      return this.flashcards[this.currentCardIndex] || null;
    },
    
    nextCard() {
      if (this.currentCardIndex < this.flashcards.length - 1) {
        this.clearHighlights(); // Clear highlights before changing card
        this.currentCardIndex++;
        this.showingAnswer = false;
      }
      // No else clause - this removes the alert and restart logic
    },
    
    prevCard() {
      if (this.currentCardIndex > 0) {
        this.clearHighlights(); // Clear highlights before changing card
        this.currentCardIndex--;
        this.showingAnswer = false;
      }
    },
    
    showAnswer() {
      // Only show answer if not in truth mode or if user has already submitted an answer
      if (!this.truthmode || this.hasSubmittedAnswer()) {
        this.showingAnswer = true;
      } else {
        // Optional: provide feedback that user needs to submit an answer first
        console.log('In truth mode - must submit an answer first');
      }
    },
    
    // Touch event handlers for swipe
    handleTouchStart(event) {
      this.touchStartX = event.touches[0].clientX;
      this.touchStartY = event.touches[0].clientY;
    },
    
    handleTouchMove(event) {
      // Prevent default to avoid scroll while swiping
      if (this.touchStartX !== null) {
        event.preventDefault();
      }
    },
    
    handleTouchEnd(event) {
      if (!this.touchStartX || !this.touchStartY) return;
      
      const touchEndX = event.changedTouches[0].clientX;
      const touchEndY = event.changedTouches[0].clientY;
      
      const diffX = this.touchStartX - touchEndX;
      const diffY = this.touchStartY - touchEndY;
      
      // Detect horizontal swipe (if it's greater than vertical)
      if (Math.abs(diffX) > Math.abs(diffY)) {
        if (diffX > 50) { // Right to left swipe
          this.nextCard();
        } else if (diffX < -50) { // Left to right swipe
          this.prevCard();
        }
      } 
      // Detect vertical swipe (bottom to top) - only if not in truth mode or answer submitted
      else if (diffY > 50) {
        // Check truth mode before showing answer
        if (!this.truthmode || this.hasSubmittedAnswer()) {
          this.showAnswer();
        }
      }
      
      this.touchStartX = null;
      this.touchStartY = null;
    },

    // Modify setMode to reset flashcard session
    setMode(newMode) {
      this.mode = newMode;
      this.inFlashcardSession = false;
      
      if (newMode === 'manage') {
        this.loadImages();
      }
    },

    handleTextSelection() {
      const selection = window.getSelection();
      if (!selection.rangeCount) return;
      
      const range = selection.getRangeAt(0);
      const selectedText = range.toString().trim();
      
      if (selectedText) {
        // Create a span for highlighting
        const highlightSpan = document.createElement('span');
        highlightSpan.className = 'highlighted';
        
        // Apply highlight
        try {
          range.surroundContents(highlightSpan);
          this.selectedRanges.push(highlightSpan);
          selection.removeAllRanges(); // Clear selection after highlighting
        } catch (e) {
          console.error("Couldn't highlight selection:", e);
        }
      }
    },

    clearHighlights() {
      this.selectedRanges.forEach(span => {
        if (span.parentNode) {
          // Replace the highlighted span with its text content
          const text = document.createTextNode(span.textContent);
          span.parentNode.replaceChild(text, span);
        }
      });
      this.selectedRanges = [];
    },


    //
    // quick mode
    // 

    // Submit user's answer
    submitAnswer(isTrue) {
      // Get the current question's answer
      const answer = this.currentCard?.answer;
      
      // Normalize the correct answer to boolean
      let correctAnswerValue;
      
      if (typeof answer === 'boolean') {
        correctAnswerValue = answer;
      } else if (typeof answer === 'string') {
        // String comparison needs to handle multiple formats
        correctAnswerValue = answer === '〇' || 
                            answer.toLowerCase() === 'true' || 
                            answer === true;
      } else {
        // Default if answer is undefined or in unexpected format
        correctAnswerValue = false;
      }
      
      // Store user's submission with proper comparison
      this.userAnswers[this.currentCardIndex] = {
        submitted: isTrue,
        correct: isTrue === correctAnswerValue
      };
      
      // Update correct count
      this.correctCount = this.userAnswers.filter(a => a && a.correct).length;
      
      // Show the answer
      this.showAnswer();
      
      console.log(`Question ${this.currentCardIndex + 1}: User answered ${isTrue ? '〇' : '×'}, correct answer is ${correctAnswerValue ? '〇' : '×'}`);
    },

    // Check if user has submitted an answer for current card
    hasSubmittedAnswer() {
      return this.userAnswers[this.currentCardIndex] !== undefined;
    },
    
    // Get the submission for current card
    getCurrentSubmission() {
      return this.userAnswers[this.currentCardIndex];
    },



    // highlights
    async applyAiHighlights() {
      if (!this.currentCard?.text || this.aiHighlightsLoading) return;
      
      this.aiHighlightsLoading = true;
      
      try {
        // First, clear any existing highlights
        this.clearHighlights();
        
        const response = await fetchWithAuth('/api/analyzeText', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            text: this.currentCard.text
          })
        });
        
        if (!response.ok) throw new Error('Failed to analyze text');
        
        const result = await response.json();
        
        // Get the text element
        const textElement = document.querySelector('.text-selectable');
        if (!textElement) return;
        
        // Store original text to restore if needed
        if (!textElement.dataset.originalText) {
          textElement.dataset.originalText = textElement.textContent;
        }
        
        let text = textElement.dataset.originalText;
        
        // Apply blue highlights
        if (result.blueHighlights && result.blueHighlights.length > 0) {
          for (const term of result.blueHighlights) {
            if (term && text.includes(term)) {
              text = text.replace(
                new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), 
                `<span class="highlight-blue">${term}</span>`
              );
            }
          }
        }
        
        // Apply red highlights
        if (result.redHighlights && result.redHighlights.length > 0) {
          for (const term of result.redHighlights) {
            if (term && text.includes(term)) {
              text = text.replace(
                new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), 
                `<span class="highlight-red">${term}</span>`
              );
            }
          }
        }
        
        // Update the text with highlights
        textElement.innerHTML = text;
        
      } catch (error) {
        console.error('Error applying AI highlights:', error);
      } finally {
        this.aiHighlightsLoading = false;
      }
    },

    // Modify the existing clearHighlights method to handle AI highlights
    clearHighlights() {
      // Clear manual highlights
      this.selectedRanges.forEach(span => {
        if (span.parentNode) {
          const text = document.createTextNode(span.textContent);
          span.parentNode.replaceChild(text, span);
        }
      });
      this.selectedRanges = [];
      
      // Clear AI highlights
      const textElement = document.querySelector('.text-selectable');
      if (textElement && textElement.dataset.originalText) {
        textElement.textContent = textElement.dataset.originalText;
        delete textElement.dataset.originalText;
      }
    }


}));});