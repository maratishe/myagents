// npm install axios sqlite3 sqlite openai
const axios = require('axios');
const sqlite3 = require('sqlite3').verbose();
const { open } = require('sqlite');
const path = require('path');
const fs = require('fs');
const { OpenAI } = require('openai');

// Parse command line arguments
const [,, prNumber, repoFullName] = process.argv;

// Configuration from environment variables
const githubToken = process.env.PAT;
const openaiApiKey = process.env.OPENAI_KEY;
const [repoOwner, repoName] = repoFullName.split('/');

// Database path
const DB_PATH = path.join(process.cwd(), 'vectorstore.db');

// Initialize OpenAI client
const openai = new OpenAI({ apiKey: openaiApiKey });

// GitHub API client
const github = axios.create({
  baseURL: 'https://api.github.com',
  headers: {
    'Authorization': `token ${githubToken}`,
    'Accept': 'application/vnd.github.v3+json',
    'User-Agent': 'GitHub-PR-Bot'
  }
});

// Convert buffer to vector (float32 array)
function bufferToVector(buffer) {
  if (!buffer) return null;
  
  const result = [];
  for (let i = 0; i < buffer.length; i += 4) {
    result.push(buffer.readFloatLE(i));
  }
  return result;
}

// Convert embedding array to Buffer for SQLite storage
function embeddingToBuffer(embedding) {
  if (!embedding) return null;
  
  const buffer = Buffer.alloc(embedding.length * 4);
  embedding.forEach((value, i) => {
    buffer.writeFloatLE(value, i * 4);
  });
  
  return buffer;
}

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

// Get current PR data and content
async function getCurrentPR() {
  try {
    // Get PR metadata
    const url = `/repos/${repoOwner}/${repoName}/pulls/${prNumber}`;
    const response = await github.get(url);
    const prData = response.data;
    
    // Get PR comments
    const commentsUrl = `/repos/${repoOwner}/${repoName}/issues/${prNumber}/comments`;
    const commentsResponse = await github.get(commentsUrl);
    const comments = commentsResponse.data;
    
    // Combine PR body with comments
    const commentTexts = comments.map(comment => comment.body || '').join('\n\n');
    const bodyWithComments = `${prData.body || ''}\n\n${commentTexts}`;
    
    // Get PR diff
    const diffResponse = await github.get(url, {
      headers: {
        'Accept': 'application/vnd.github.v3.diff' // Request diff format
      }
    });
    const diff = diffResponse.data;
    
    return {
      number: prData.number,
      title: prData.title,
      url: prData.html_url,
      user: prData.user.login,
      body: bodyWithComments,
      diff: diff
    };
  } catch (error) {
    console.error(`Error fetching PR #${prNumber}:`, error.message);
    throw error;
  }
}

async function postSimilarityResults(results) {
  try {
    const url = `/repos/${repoOwner}/${repoName}/issues/${prNumber}/comments`;
    await github.post(url, { body: results });
    console.log('✅ Similarity results posted successfully');
  } catch (error) {
    console.error('❌ Error posting results:', error.response?.data || error.message);
    throw error;
  }
}

async function main() {
  console.log(`Processing /more command for PR #${prNumber} in ${repoFullName}`);
  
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
    
    // Get the current PR with its data, comments, and diff
    console.log("Fetching current PR data and generating embeddings...");
    const currentPR = await getCurrentPR();
    
    // Generate embeddings for the current PR
    const prBodyEmbedding = await generateEmbedding(currentPR.body);
    const prDiffEmbedding = await generateEmbedding(currentPR.diff);
    
    console.log(`Generated embeddings for PR #${currentPR.number}`);
    
    // 1. Find similar issues using PR body embedding
    const allIssues = await db.all(`
      SELECT id, url, title, user, vector 
      FROM issues
    `);
    
    const similarIssues = findTopMatches(prBodyEmbedding, allIssues);
    console.log(`Found ${similarIssues.length} similar issues`);
    
    // 2. Find similar PRs by text
    const allPRs = await db.all(`
      SELECT id, number, title, url, user, vector 
      FROM prs
    `);
    
    const similarPRsByText = findTopMatches(prBodyEmbedding, allPRs);
    console.log(`Found ${similarPRsByText.length} similar PRs by text`);
    
    // 3. Find similar PRs by code diff
    let similarPRsByCode = [];
    
    if (prDiffEmbedding) {
      const allPRDiffs = await db.all(`
        SELECT prs.id, prs.number, prs.title, prs.url, prs.user, code_diffs.vector 
        FROM prs 
        JOIN code_diffs ON prs.id = code_diffs.pr
      `);
      
      similarPRsByCode = findTopMatches(prDiffEmbedding, allPRDiffs);
      console.log(`Found ${similarPRsByCode.length} similar PRs by code diff`);
    } else {
      console.log("No code diff embedding generated");
    }
    
    // Format the results as markdown
    const resultsMarkdown = `
## 🔍 類似検索結果 / Similarity Search Results

### 👥 類似する Issue / Similar Issues
${formatIssueResultsMd(similarIssues)}

### 📄 テキスト内容が類似する PR / PRs with Similar Content
${formatPRResultsMd(similarPRsByText)}

### 💻 コード変更が類似する PR / PRs with Similar Code Changes
${formatPRResultsMd(similarPRsByCode)}

---
*類似度は、ベクトル埋め込みを使用してテキストまたはコード変更に基づいて計算されます / Similarity is calculated based on text or code changes using vector embeddings*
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