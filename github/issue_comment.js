// npm install axios sqlite3 sqlite aws-sdk
const axios = require('axios');
const sqlite3 = require('sqlite3').verbose();
const { open } = require('sqlite');
const path = require('path');
const fs = require('fs');
const { OpenAI } = require('openai');

// Parse command line arguments
const [,, issueNumber, repoFullName] = process.argv;

// Initialize OpenAI client
const openaiApiKey = process.env.OPENAI_KEY;
const openai = new OpenAI({ apiKey: openaiApiKey });

// GitHub API configuration
const githubToken = process.env.PAT;
const [repoOwner, repoName] = repoFullName.split('/');

// Database path
const DB_PATH = path.join(process.cwd(), 'vectorstore.db');

// GitHub API client
const github = axios.create({
  baseURL: 'https://api.github.com',
  headers: {
    'Authorization': `token ${githubToken}`,
    'Accept': 'application/vnd.github.v3+json',
    'User-Agent': 'GitHub-Issues-Bot'
  }
});


// Generate embedding for text using OpenAI
async function generateEmbedding(text) {
  try {
    if (!text || text.trim() === '') {
      return null;
    }
    
    const response = await openai.embeddings.create({
      model: 'text-embedding-3-small',
      input: text.slice(0, 8000) // Limit to avoid token limits
    });
    
    return response.data[0].embedding;
  } catch (error) {
    console.error('Error generating embedding:', error.message);
    return null;
  }
}

// Get current issue data and content
async function getCurrentIssue() {
  try {
    // Get issue metadata
    const url = `/repos/${repoOwner}/${repoName}/issues/${issueNumber}`;
    const response = await github.get(url);
    const issueData = response.data;
    
    // Get issue comments
    const commentsUrl = `/repos/${repoOwner}/${repoName}/issues/${issueNumber}/comments`;
    const commentsResponse = await github.get(commentsUrl);
    const comments = commentsResponse.data;
    
    // Combine issue body with all comments
    const commentTexts = comments.map(comment => comment.body || '').join('\n\n');
    const bodyWithComments = `${issueData.body || ''}\n\n${commentTexts}`;
    
    return {
      number: issueData.number,
      title: issueData.title,
      url: issueData.html_url,
      user: issueData.user.login,
      body: bodyWithComments
    };
  } catch (error) {
    console.error(`Error fetching issue #${issueNumber}:`, error.message);
    throw error;
  }
}


// Convert buffer to vector (float32 array)
function bufferToVector(buffer) {
  if (!buffer) return null;
  
  const result = [];
  for (let i = 0; i < buffer.length; i += 4) {
    result.push(buffer.readFloatLE(i));
  }
  return result;
}

// Calculate cosine similarity between two vectors
function cosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
  
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < vecA.length; i++) {
    dotProduct += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }

  if (normA === 0 || normB === 0) return 0;
  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

// Find top matches by vector similarity
function findTopMatches(sourceVector, items, count = 5) {
  if (!sourceVector) return [];
  
  // Calculate similarity for each item
  const withSimilarity = items
    .filter(item => item.vector)
    .map(item => {
      const itemVector = bufferToVector(item.vector);
      return {
        ...item,
        similarity: cosineSimilarity(sourceVector, itemVector)
      };
    })
    .filter(item => item.similarity > 0)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, count);
    
  return withSimilarity;
}

// Format result output for issues in markdown
function formatIssueResultsMd(results) {
  if (results.length === 0) return "*類似する Issue は見つかりませんでした / No similar issues found*";
  
  return results.map((item, i) => 
    `${i+1}. [${item.title}](${item.url})\n` +
    `   👤 ${item.user} | 🔍 類似度: ${(item.similarity * 100).toFixed(2)}%`
  ).join('\n\n');
}

// Format result output for PRs in markdown
function formatPRResultsMd(results) {
  if (results.length === 0) return "*類似する PR は見つかりませんでした / No similar PRs found*";
  
  return results.map((item, i) => 
    `${i+1}. [PR #${item.number}: ${item.title}](${item.url})\n` +
    `   👤 ${item.user} | 🔍 類似度: ${(item.similarity * 100).toFixed(2)}%`
  ).join('\n\n');
}

async function getIssueByNumber(issueUrl) {
  try {
    // Extract issue number from URL if needed
    const url = `/repos/${repoOwner}/${repoName}/issues/${issueNumber}`;
    const response = await github.get(url);
    return response.data;
  } catch (error) {
    console.error(`Error fetching issue #${issueNumber}:`, error.message);
    throw error;
  }
}

async function postSimilarityResults(results) {
  try {
    const url = `/repos/${repoOwner}/${repoName}/issues/${issueNumber}/comments`;
    await github.post(url, { body: results });
    console.log('✅ Similarity results posted successfully');
  } catch (error) {
    console.error('❌ Error posting results:', error.response?.data || error.message);
    throw error;
  }
}

async function main() {
  console.log(`Processing /more command for issue #${issueNumber} in ${repoFullName}`);
  
  try {
    // Check if database exists
    if (!fs.existsSync(DB_PATH)) {
      console.error(`Database file not found: ${DB_PATH}`);
      process.exit(1);
    }
    
    // Connect to the database
    const db = await open({
      filename: DB_PATH,
      driver: sqlite3.Database
    });
    
    console.log("Connected to vector database");
    
    // Get the current issue with its data and comments
    console.log("Fetching current issue data and generating embeddings...");
    const currentIssue = await getCurrentIssue();
    
    // Generate embeddings for the current issue
    const issueEmbedding = await generateEmbedding(currentIssue.body);
    
    console.log(`Generated embeddings for issue #${currentIssue.number}`);
    
    // Find similar issues using issue embedding
    const allIssues = await db.all(`
      SELECT id, url, title, user, vector 
      FROM issues
    `);
    
    const similarIssues = findTopMatches(issueEmbedding, allIssues);
    console.log(`Found ${similarIssues.length} similar issues`);
    
    // Find related PRs
    const allPRs = await db.all(`
      SELECT id, number, title, url, user, vector 
      FROM prs
    `);
    
    const relatedPRs = findTopMatches(issueEmbedding, allPRs);
    console.log(`Found ${relatedPRs.length} related PRs`);
    
    // Format the results as markdown
    const resultsMarkdown = `
## 🔍 類似検索結果 / Similarity Search Results

### 👥 類似する Issue / Similar Issues
${formatIssueResultsMd(similarIssues)}

### 🛠️ 関連する PR / Related Pull Requests
${formatPRResultsMd(relatedPRs)}

---
*類似度は、ベクトル埋め込みを使用してテキスト内容に基づいて計算されます / Similarity is calculated based on text content using vector embeddings*
`;
    
    // Post the results as a comment
    await postSimilarityResults(resultsMarkdown);
    
    await db.close();
    
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}


// Run the script
main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});