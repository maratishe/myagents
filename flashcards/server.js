// npm install express body-parser better-sqlite3 sqlite-vss @google/generative-ai cors hnswlib-node ws openai
import express from 'express';
import bodyParser from 'body-parser';
import path from 'path';
import { fileURLToPath } from 'url';
import cors from 'cors';
import OpenAI from 'openai';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { WebSocketServer } from 'ws';
import http from 'http';
import { exec } from 'child_process';
import { promisify } from 'util';

const execPromise = promisify(exec);

// Import functions and constants from functions.js
import { 
  db,
  openai,
  genAI,
  authenticateRequest,
  setupDatabase,
  // flashcards
  calculateFileMd5,
  ensureQuestionsTable,
  storeFlashcard,
  closeDatabase,
  storeTextWithEmbedding,
  searchSimilarText,
  AUTH_KEY,
  PORT
} from './functions.js';

// Get current file directory with ESM support
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Initialize Express app
const app = express();
app.use(cors());
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, 'public')));

// Create HTTP server to host both Express and WebSocket
const server = http.createServer(app);

app.get(`/${AUTH_KEY}`, (req, res) => {
  const html = fs.readFileSync(path.join(__dirname, 'client.html'), 'utf8')
    .replace(/__AUTH_KEY__/g, AUTH_KEY);
  res.type('html').send(html);
});


// Initialize database
try {
  setupDatabase();
  ensureQuestionsTable();
} catch (error) {
  console.error('Error initializing database:', error);
  process.exit(1);
}




// Import fs module if it's not already imported
import fs from 'fs';

// Serve client.html with AUTH_KEY injected
app.get(`/${AUTH_KEY}`, (req, res) => {
  const html = fs.readFileSync(path.join(__dirname, 'client.html'), 'utf8')
    .replace(/__AUTH_KEY__/g, AUTH_KEY);
  res.type('html').send(html);
});

// Serve static files with fixed paths but still secured
app.get(`/${AUTH_KEY}/style.css`, (req, res) => {
  const referer = req.headers.referer;
  // Only allow access if coming from authenticated page
  if (referer && referer.includes(AUTH_KEY)) {
    res.sendFile(path.join(__dirname, 'style.css'));
  } else {
    res.status(403).send('Forbidden');
  }
});

app.get(`/${AUTH_KEY}/app.js`, (req, res) => {
  const referer = req.headers.referer;
  // Only allow access if coming from authenticated page
  if (referer && referer.includes(AUTH_KEY)) {
    res.sendFile(path.join(__dirname, 'app.js'));
  } else {
    res.status(403).send('Forbidden');
  }
});

// List all JPG/JPEG/PNG files in the directory - now under /api
app.use('/api/images', authenticateRequest);
app.get('/api/images', (req, res) => {
  try {
    const files = fs.readdirSync(__dirname)
      .filter(file => /\.(jpg|jpeg|png)$/i.test(file))
      .map(file => ({ path: file }));
      
    res.json({ images: files });
  } catch (error) {
    console.error('Error listing images:', error);
    res.status(500).json({ error: 'Failed to list images' });
  }
});

// Serve individual image files securely - now under /api
app.use('/api/image/:filename', authenticateRequest);
app.get('/api/image/:filename', (req, res) => {
  const filename = req.params.filename;
  // Basic security check to prevent directory traversal
  const sanitizedFilename = path.basename(filename);
  
  const filePath = path.join(__dirname, sanitizedFilename);
  
  // Check if file exists
  if (fs.existsSync(filePath)) {
    res.sendFile(filePath);
  } else {
    res.status(404).send('Image not found');
  }
});

// Endpoint to process images with OpenAI for text extraction
app.use('/api/processImage', authenticateRequest);
app.post('/api/processImage', async (req, res) => {
  try {
    const { imagePath } = req.body;
    
    if (!imagePath) {
      return res.status(400).json({ error: 'Image path is required' });
    }
    
    // Basic security check to prevent directory traversal
    const sanitizedFilename = path.basename(imagePath);
    const filePath = path.join(__dirname, sanitizedFilename);
    
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Image not found' });
    }
    
    // Read the image file as base64
    const imageBuffer = fs.readFileSync(filePath);
    const base64Image = imageBuffer.toString('base64');
    
    // Process with OpenAI Vision model
    const prompt = ""
    + "This image contains Japanese text from a driver's license exam. "
    + "Extract the question text in Japanese and identify whether the answer is '〇' (correct/true) or '×' (incorrect/false). "
    + "Return the result as a JSON object with 'text' containing the Japanese question and 'answer' as either true (for 〇) or false (for ×). "
    + "If you cannot determine the answer, omit the 'answer' field.";
    const response = await openai.chat.completions.create({
      model: "gpt-4o",
      max_tokens: 1000,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: prompt,
            },
            {
              type: "image_url",
              image_url: {
                url: `data:image/jpeg;base64,${base64Image}`
              }
            }
          ]
        }
      ]
    });
    
    // Try to parse the response
    let result = {};
    try {
      const content = response.choices[0].message.content;
      console.log('');
      console.log('');
      console.log('OpenAI response content:', content);
      
      // First try to extract JSON directly
      const jsonMatch = content.match(/```json\s*(\{[\s\S]*?\})\s*```/) || 
                       content.match(/\{[\s\S]*"text"[\s\S]*\}/);
                       
      if (jsonMatch) {
        result = JSON.parse(jsonMatch[1] || jsonMatch[0]);
      } else {
        // Fallback to simple parsing
        result = {
          text: content.includes("text") ? 
                content.split("text")[1].split("\n")[0].replace(/[":,}]/g, "").trim() : 
                content
        };
        
        if (content.includes("answer")) {
          const answerPart = content.toLowerCase();
          result.answer = answerPart.includes("true") || answerPart.includes("〇");
        }
      }
    } catch (parseError) {
      console.error('Error parsing OpenAI response:', parseError);
      return res.status(500).json({ 
        error: 'Failed to parse AI response', 
        rawResponse: response.choices[0].message.content
      });
    }
    
    return res.json(result);
  } catch (error) {
    console.error('Error processing image with OpenAI:', error);
    return res.status(500).json({ error: `Image processing failed: ${error.message}` });
  }
});

// Endpoint to save flashcard
app.use('/api/saveFlashcard', authenticateRequest);
app.post('/api/saveFlashcard', async (req, res) => {
  try {
    const { textCard, imageCard, answer } = req.body;
    
    if (!textCard || !textCard.text) {
      return res.status(400).json({ error: 'Question text is required' });
    }
    
    // Store the flashcard
    const result = await storeFlashcard(textCard, imageCard, answer);
    return res.json(result);
    
  } catch (error) {
    console.error('Error saving flashcard:', error);
    return res.status(500).json({ 
      error: `Failed to save flashcard: ${error.message}`
    });
  }
});

// Endpoint to get question count
app.use('/api/questionCount', authenticateRequest);
app.get('/api/questionCount', (req, res) => {
  try {
    const count = db.prepare('SELECT COUNT(*) as count FROM questions').get();
    res.json({ count: count.count });
  } catch (error) {
    console.error('Error getting question count:', error);
    res.status(500).json({ error: 'Failed to get question count' });
  }
});

// Endpoint to get used image hashes
app.use('/api/usedImageHashes', authenticateRequest);
app.get('/api/usedImageHashes', (req, res) => {
  try {
    const results = db.prepare('SELECT img_md5s FROM questions').all();
    // Combine all MD5 hashes into a single array
    const usedHashes = new Set();
    results.forEach(row => {
      const hashes = row.img_md5s.split(' ');
      hashes.forEach(hash => usedHashes.add(hash));
    });
    
    res.json({ hashes: Array.from(usedHashes) });
  } catch (error) {
    console.error('Error getting used image hashes:', error);
    res.status(500).json({ error: 'Failed to get used image hashes' });
  }
});

// Endpoint to get image hash
app.use('/api/imageHash/:filename', authenticateRequest);
app.get('/api/imageHash/:filename', async (req, res) => {
  try {
    const filename = req.params.filename;
    // Basic security check to prevent directory traversal
    const sanitizedFilename = path.basename(filename);
    const filePath = path.join(__dirname, sanitizedFilename);
    
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Image not found' });
    }
    
    const hash = await calculateFileMd5(filePath);
    res.json({ hash });
  } catch (error) {
    console.error('Error calculating image hash:', error);
    res.status(500).json({ error: 'Failed to calculate image hash' });
  }
});


//////
/// use mode
/////

// Add this new endpoint for flashcard "use" mode
app.use('/api/use', authenticateRequest);
app.get('/api/use', async (req, res) => {
  try {
    const mode = req.query.mode || 'random';
    const count = parseInt(req.query.count) || 5;
    console.log('');
    console.log(`== use mode ${mode} with count ${count}`);
    
    // Validate count
    if (count < 1) {
      return res.status(400).json({ error: 'Count must be between 1 and 50' });
    }
    
    // Get total question count
    const totalCount = db.prepare('SELECT COUNT(*) as count FROM questions').get();
    
    if (totalCount.count === 0) {
      return res.json({ questions: [] });
    }
    
    let questions = [];
    
    if (mode === 'random') {
      // For random mode, simply select random questions
      questions = db.prepare(`
        SELECT id, text, image, answer FROM questions 
        ORDER BY RANDOM() 
        LIMIT ?
      `).all(count);
      
    } else if (mode === 'similar') {
      // For similar mode:
      // 1. First get a random question
      const randomQuestion = db.prepare(`
        SELECT id, text, image, answer, embedding FROM questions
        ORDER BY RANDOM()
        LIMIT 1
      `).get();
      
      if (!randomQuestion) {
        return res.json({ questions: [] });
      }
      
      questions.push({
        id: randomQuestion.id,
        text: randomQuestion.text,
        imageData: randomQuestion.image,
        answer: randomQuestion.answer
      });
      
      // 2. Then find similar questions based on vector similarity
      const similarQuestions = db.prepare(`
        SELECT questions.id, questions.text, questions.image, questions.answer, questions_vss.distance
        FROM questions_vss
        JOIN questions ON questions_vss.rowid = questions.id
        WHERE questions.id != ?
        AND vss_search(questions_vss.embedding, vss_search_params(?, 10))
        ORDER BY questions_vss.distance
        LIMIT ?
      `).all(randomQuestion.id, randomQuestion.embedding, count - 1);
      
      // Add similar questions to the results
      questions = [
        ...questions,
        ...similarQuestions.map(q => ({
          id: q.id,
          text: q.text,
          imageData: q.image,
          answer: q.answer
        }))
      ];
    } else {
      return res.status(400).json({ error: 'Invalid mode. Use "random" or "similar".' });
    }
    
    // Format the response
    const formattedQuestions = questions.map(q => ({
      id: q.id,
      text: q.text,
      imageData: q.imageData || q.image || null,
      answer: q.answer
    }));
    
    return res.json({ questions: formattedQuestions });
    
  } catch (error) {
    console.error('Error fetching questions for use mode:', error);
    return res.status(500).json({ error: 'Failed to fetch questions' });
  }
});



///////////////
/////////// vector store
//////////////

// Endpoint to store text with OpenAI embedding
app.use('/openai/put', authenticateRequest);
app.post('/openai/put', async (req, res) => {
  try {
    const { text, tags, json } = req.body;
    const result = await storeTextWithEmbedding(text, tags, json, true);
    return res.json(result);
  } catch (error) {
    console.error('Error in openai/put:', error);
    return res.status(500).json({ error: `Failed to process text: ${error.message}` });
  }
});

// Endpoint to query by similarity using OpenAI embeddings
app.use('/openai/get', authenticateRequest);
app.post('/openai/get', async (req, res) => {
  try {
    const { question, limit, tags } = req.body;
    const results = await searchSimilarText(question, limit, tags, true);
    return res.json(results);
  } catch (error) {
    console.error('Error in openai/get:', error);
    return res.status(500).json({ error: `Search failed: ${error.message}` });
  }
});


// endpoint for analyzing flashcard text
app.use('/api/analyzeText', authenticateRequest);
app.post('/api/analyzeText', async (req, res) => {
  try {
    const { text } = req.body;
    
    if (!text) {
      return res.status(400).json({ error: 'Text is required' });
    }
    
    // Process with OpenAI
    const prompt = `
      You are analyzing a Japanese driving test question. Identify and categorize parts of the text as follows:
      
      1. BLUE highlights: Key terms, keywords, numbers, and important driving vocabulary. These include:
         - Specific distances or measurements
         - Speed limits
         - Road signs and signals
         - Driving terminology
         - Direction terms (left/right turns, intersections)
         - etc., use your best judgement to extract parts of the question that form the core context.
      
      2. RED highlights: Tricky or confusing elements that require special attention. These include:
         - Strong statements like "allowed", "forbidden", etc. that need to stand out in the qeustion.
         - Contradictions to standard driving rules
         - Linguistic twists or grammar that could be misunderstood or are supposed to be slightly confusing
         - Statements that express the opposite of what is allowed
         - Confusing conditionals or exceptions
         - etc., use your best judgement to extract grammatic and syntactic parts of the question that connect together the blue-highligted parts of the context.
      
      Return a JSON object with these arrays:
      {
        "blueHighlights": ["term1", "term2"],
        "redHighlights": ["tricky phrase1", "tricky phrase2"]
      }
      
      Each array should contain the exact Japanese text segments that should be highlighted. Don't translate the terms.
    `;
    
    const response = await openai.chat.completions.create({
      model: "gpt-4o",
      max_tokens: 1000,
      messages: [
        {
          role: "system",
          content: prompt
        },
        {
          role: "user",
          content: text
        }
      ]
    });
    
    // Parse the response
    let result = {};
    try {
      const content = response.choices[0].message.content;
      console.log('OpenAI analysis response:', content);
      
      // Extract JSON from the response
      const jsonMatch = content.match(/```json\s*(\{[\s\S]*?\})\s*```/) || 
                       content.match(/\{[\s\S]*"blueHighlights"[\s\S]*\}/);
                       
      if (jsonMatch) {
        result = JSON.parse(jsonMatch[1] || jsonMatch[0]);
      } else {
        // Fallback parsing
        result = {
          blueHighlights: [],
          redHighlights: []
        };
      }
    } catch (parseError) {
      console.error('Error parsing OpenAI response:', parseError);
      return res.status(500).json({ 
        error: 'Failed to parse AI response', 
        rawResponse: response.choices[0].message.content
      });
    }
    
    return res.json(result);
  } catch (error) {
    console.error('Error analyzing text with OpenAI:', error);
    return res.status(500).json({ error: `Text analysis failed: ${error.message}` });
  }
});



// ================ WEBSOCKET SERVER ================

// Create WebSocket server
let wss;
//wss = new WebSocketServer({ server });

// WebSocket connection handler
if (0) wss.on('connection', function connection(ws, req) {
  let authenticated = false;
  
  console.log('New WebSocket connection established');
  
  // Send welcome message
  ws.send(JSON.stringify({
    type: 'info',
    message: 'Connected to vector search server. Please authenticate.'
  }));
  
  // Message handler
  ws.on('message', async function incoming(message) {
    try {
      const data = JSON.parse(message);
      
      // Handle authentication
      if (data.type === 'auth') {
        if (data.key === AUTH_KEY) {
          authenticated = true;
          ws.send(JSON.stringify({
            type: 'auth',
            status: 'success',
            message: 'Authentication successful'
          }));
        } else {
          ws.send(JSON.stringify({
            type: 'auth',
            status: 'error',
            message: 'Authentication failed'
          }));
        }
        return;
      }
      
      // Require authentication for other operations
      if (!authenticated) {
        ws.send(JSON.stringify({
          type: 'error',
          message: 'Not authenticated'
        }));
        return;
      }
      
      // Handle operations
      switch (data.type) {
        case 'store':
          console.log('(websocket) store command)');
          try {
            const storeResult = await storeTextWithEmbedding(
              data.text, 
              data.tags || "", 
              data.json || {}, 
              data.useOpenAI || false
            );
            ws.send(JSON.stringify({
              type: 'store',
              status: 'success',
              result: storeResult,
              requestId: data.requestId
            }));
          } catch (error) {
            ws.send(JSON.stringify({
              type: 'store',
              status: 'error',
              message: error.message,
              requestId: data.requestId
            }));
          }
          break;
          
        case 'search':
          console.log('(websocket) search command)');
          try {
            const searchResults = await searchSimilarText(
              data.question, 
              data.limit || 5, 
              data.tags || null, 
              data.useOpenAI || false
            );
            ws.send(JSON.stringify({
              type: 'search',
              status: 'success',
              results: searchResults,
              requestId: data.requestId
            }));
          } catch (error) {
            ws.send(JSON.stringify({
              type: 'search',
              status: 'error',
              message: error.message,
              requestId: data.requestId
            }));
          }
          break;
          
        default:
          ws.send(JSON.stringify({
            type: 'error',
            message: 'Unknown operation type',
            requestId: data.requestId
          }));
      }
    } catch (error) {
      console.error('Error processing WebSocket message:', error);
      ws.send(JSON.stringify({
        type: 'error',
        message: 'Failed to process message: ' + error.message
      }));
    }
  });
  
  // Handle disconnection
  ws.on('close', function close() {
    console.log('WebSocket connection closed');
  });
});

// Start the server
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`WebSocket and HTTP endpoints available`);
});

// Handle server shutdown
process.on('SIGINT', () => {
  console.log('Closing database connection...');
  closeDatabase();
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('Closing database connection...');
  closeDatabase();
  process.exit(0);
});