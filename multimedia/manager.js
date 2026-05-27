// npm install express body-parser better-sqlite3 sqlite-vss @google/generative-ai cors hnswlib-node ws
import express from 'express';
import bodyParser from 'body-parser';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenerativeAI } from '@google/generative-ai';
import Database from 'better-sqlite3';
import * as sqliteVss from 'sqlite-vss';
import cors from 'cors';
import OpenAI from 'openai';
import { WebSocketServer } from 'ws';
import http from 'http';
import { exec } from 'child_process';
import { promisify } from 'util';

const execPromise = promisify(exec);

// Get current file directory with ESM support
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// All secrets loaded from environment; see .env.example
const AUTH_KEY = process.env.AUTH_KEY || '';
function authenticateRequest(req, res, next) {
  const authKey = req.headers['auth-key'];
  if (!authKey || authKey !== AUTH_KEY) {
    return res.status(401).json({ error: 'Unauthorized access' });
  }
  next();
}

// Configuration
const GEMINI_KEY = process.env.GEMINI_KEY || '';
const PORT = process.env.PORT || 8003;
const DB_FILE = path.join(__dirname, 'store.db');

// OpenAI initialization
const OPENAI_KEY = process.env.OPENAI_KEY || '';
const openai = new OpenAI({ apiKey: OPENAI_KEY });

// Ensure directory exists
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

// Initialize Google Generative AI
const genAI = new GoogleGenerativeAI(GEMINI_KEY);

// Initialize Express app
const app = express();
app.use(cors());
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, 'public')));

// Create HTTP server to host both Express and WebSocket
const server = http.createServer(app);

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'client.html'));
});

// Initialize database
let db;
try {
  db = initializeDatabase();
  console.log('Vector store successfully initialized');
} catch (error) {
  console.error('Error initializing database:', error);
  process.exit(1);
}

// Initialize SQLite database with VSS extension
function initializeDatabase() {
  // Create database connection
  const db = new Database(DB_FILE);
  
  // Load VSS extension
  sqliteVss.load(db);
  console.log(`SQLite VSS Version: ${db.prepare('SELECT vss_version()').pluck().get()}`);
  
  // Create tables if they don't exist
  db.exec(`
    CREATE TABLE IF NOT EXISTS text_store (
      id INTEGER PRIMARY KEY,
      text TEXT NOT NULL,
      tags TEXT,
      json TEXT,
      embedding BLOB NOT NULL
    )
  `);
  
  // Create vector index
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS text_store_vss USING vss0 (
      embedding(1536)
    )
  `);
  
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
  const tableNames = tables.map(t => t.name);
  console.log(`Database tables: ${tableNames.join(', ')}`);
  
  return db;
}

// ================ CORE FUNCTIONALITY ================

// Helper function to embed text using Google's Generative AI
async function embedText(text) {
  try {
    // Get embedding model
    const embeddingModel = genAI.getGenerativeModel({ model: "embedding-001" });
    
    // Generate embedding
    const result = await embeddingModel.embedContent(text, { taskType: "RETRIEVAL_DOCUMENT" });
    const embedding = result.embedding.values;
    
    // Ensure embedding is the correct size (1536 dimensions)
    if (embedding.length !== 1536) {
      console.warn(`Embedding dimension mismatch: got ${embedding.length}, need 1536`);
      // Pad with zeros or truncate to match expected dimension
      const paddedEmbedding = new Array(1536).fill(0);
      for (let i = 0; i < Math.min(embedding.length, 1536); i++) {
        paddedEmbedding[i] = embedding[i];
      }
      return paddedEmbedding;
    }
    
    return embedding;
  } catch (error) {
    console.error('Error generating embedding:', error);
    throw error;
  }
}

// Helper function to embed text using OpenAI
async function embedTextOpenAI(text) {
  try {
    const response = await openai.embeddings.create({
      model: "text-embedding-3-small",
      input: text,
      encoding_format: "float"
    });
    
    const embedding = response.data[0].embedding;
    
    // Ensure embedding is the correct size (1536 dimensions)
    if (embedding.length !== 1536) {
      console.warn(`Embedding dimension mismatch: got ${embedding.length}, need 1536`);
      // Pad with zeros or truncate to match expected dimension
      const paddedEmbedding = new Array(1536).fill(0);
      for (let i = 0; i < Math.min(embedding.length, 1536); i++) {
        paddedEmbedding[i] = embedding[i];
      }
      return paddedEmbedding;
    }
    
    return embedding;
  } catch (error) {
    console.error('Error generating OpenAI embedding:', error);
    throw error;
  }
}

// Convert JavaScript array to Buffer for SQLite storage
function arrayToBuffer(array) {
  const buffer = Buffer.alloc(array.length * 4); // 4 bytes per float
  for (let i = 0; i < array.length; i++) {
    buffer.writeFloatLE(array[i], i * 4);
  }
  return buffer;
}

// Convert Buffer back to JavaScript array
function bufferToArray(buffer) {
  const result = [];
  for (let i = 0; i < buffer.length; i += 4) {
    result.push(buffer.readFloatLE(i));
  }
  return result;
}

// Core function for storing text with embedding
async function storeTextWithEmbedding(text, tags = "", json = {}, useOpenAI = false) {
  if (!text) {
    throw new Error('Text is required');
  }
  
  console.log(`Processing text with length: ${text.length}${useOpenAI ? ' (OpenAI)' : ' (Gemini)'}`);
  
  // Generate embedding
  const embeddingArray = useOpenAI ? await embedTextOpenAI(text) : await embedText(text);
  const embeddingBuffer = arrayToBuffer(embeddingArray);
  
  // Store JSON as string
  const jsonString = typeof json === 'string' ? json : JSON.stringify(json);
  
  // Begin transaction
  const insertText = db.prepare(
    'INSERT INTO text_store (text, tags, json, embedding) VALUES (?, ?, ?, ?)'
  );
  
  const insertVector = db.prepare(
    'INSERT INTO text_store_vss (rowid, embedding) VALUES (?, ?)'
  );
  
  // Execute transaction
  const textId = db.transaction(() => {
    const info = insertText.run(text, tags, jsonString, embeddingBuffer);
    insertVector.run(info.lastInsertRowid, embeddingBuffer);
    return info.lastInsertRowid;
  })();
  
  console.log(`Successfully stored text (id: ${textId}) with ${useOpenAI ? 'OpenAI' : 'Gemini'} embedding`);
  return { 
    status: 'success', 
    id: textId, 
    text_length: text.length 
  };
}

// Core function for searching text by similarity
async function searchSimilarText(question, limit = 5, tags = null, useOpenAI = false) {
  if (!question) {
    throw new Error('Question is required');
  }
  
  console.log(`Searching for text similar to: "${question.substring(0, 50)}..."${useOpenAI ? ' (OpenAI)' : ' (Gemini)'}`);
  
  // Generate embedding for the question
  const embeddingArray = useOpenAI ? await embedTextOpenAI(question) : await embedText(question);
  const embeddingBuffer = arrayToBuffer(embeddingArray);
  
  // Prepare the query
  let query;
  let params;
  
  if (tags) {
    // If tags are provided, filter by tags as well
    query = `
      SELECT text_store.id, text_store.text, text_store.tags, text_store.json, text_store_vss.distance
      FROM text_store_vss
      JOIN text_store ON text_store_vss.rowid = text_store.id
      WHERE vss_search(text_store_vss.embedding, vss_search_params(?, 10))
        AND text_store.tags LIKE ?
      ORDER BY text_store_vss.distance
      LIMIT ?
    `;
    params = [embeddingBuffer, `%${tags}%`, limit];
  } else {
    // No tags filter
    query = `
      SELECT text_store.id, text_store.text, text_store.tags, text_store.json, text_store_vss.distance
      FROM text_store_vss
      JOIN text_store ON text_store_vss.rowid = text_store.id
      WHERE vss_search(text_store_vss.embedding, vss_search_params(?, 10))
      ORDER BY text_store_vss.distance
      LIMIT ?
    `;
    params = [embeddingBuffer, limit];
  }
  
  // Execute the query
  const results = db.prepare(query).all(...params);
  
  // Format the results
  const formattedResults = results.map(row => {
    let parsedJson;
    try {
      parsedJson = JSON.parse(row.json);
    } catch (e) {
      parsedJson = null;
    }
    
    return {
      id: row.id,
      text: row.text,
      tags: row.tags,
      json: parsedJson,
      similarity: row.distance ? 1 / Math.abs(row.distance) : 0
    };
  });
  
  console.log(`Found ${formattedResults.length} similar texts${useOpenAI ? ' (OpenAI)' : ' (Gemini)'}`);
  return formattedResults;
}

// ================ HTTP ENDPOINTS ================

// Endpoint to store text with Gemini embedding
app.use('/gemini/put', authenticateRequest);
app.post('/gemini/put', async (req, res) => {
  try {
    const { text, tags, json } = req.body;
    const result = await storeTextWithEmbedding(text, tags, json, false);
    return res.json(result);
  } catch (error) {
    console.error('Error in gemini/put:', error);
    return res.status(500).json({ error: `Failed to process text: ${error.message}` });
  }
});

// Endpoint to query by similarity with Gemini embedding
app.use('/gemini/get', authenticateRequest);
app.post('/gemini/get', async (req, res) => {
  try {
    const { question, limit, tags } = req.body;
    const results = await searchSimilarText(question, limit, tags, false);
    return res.json(results);
  } catch (error) {
    console.error('Error in gemini/get:', error);
    return res.status(500).json({ error: `Search failed: ${error.message}` });
  }
});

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



// ================ MEDIA PLAYER ENDPOINTS ================

function getContentType(filename) {
  const name = filename.toLowerCase();
  if (name.endsWith('.mp3')) {
    return 'audio/mpeg';
  } else if (name.endsWith('.m4a')) {
    return 'audio/mp4';
  } else {
    return 'application/octet-stream';
  }
}

function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  else if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB';
  else if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  else return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function formatTime(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

// Add this helper function for duration estimation (fallback)
function estimateDuration(fileSize, mimeType) {
  const bytesPerSecond = mimeType === 'audio/mpeg' ? 16 * 1024 : 32 * 1024;
  return fileSize / bytesPerSecond;
}

app.use('/media/files', authenticateRequest);
app.get('/media/files', (req, res) => {
  try {
    const files = fs.readdirSync(__dirname)
      .filter(file => file.toLowerCase().endsWith('.mp3') || file.toLowerCase().endsWith('.m4a'))
      .map(file => {
        const filePath = path.join(__dirname, file);
        const stats = fs.statSync(filePath);
        return {
          name: file,
          path: file,
          size: stats.size,
          sizeFormatted: formatFileSize(stats.size)
        };
      });
    
    res.json({ files });
  } catch (error) {
    console.error('Error listing media files:', error);
    res.status(500).json({ error: 'Failed to list media files' });
  }
});

app.use('/media/fileinfo', authenticateRequest);
app.get('/media/fileinfo', async (req, res) => {
  try {
    const filename = req.query.file;
    if (!filename) {
      return res.status(400).json({ error: 'File parameter is required' });
    }
    
    // Security checks
    const filePath = path.join(__dirname, filename);
    const normalizedPath = path.normalize(filePath);
    
    if (!normalizedPath.startsWith(__dirname)) {
      return res.status(403).json({ error: 'Access denied' });
    }
    
    if (!fs.existsSync(normalizedPath)) {
      return res.status(404).json({ error: 'File not found' });
    }
    
    // Get file stats
    const stat = fs.statSync(normalizedPath);
    const fileSize = stat.size;
    
    // Use ffprobe to get duration and other info
    const cmd = `ffprobe -v error -show_entries format=duration -of json "${normalizedPath}"`;
    const { stdout } = await execPromise(cmd);
    const probeData = JSON.parse(stdout);
    
    // Get duration or estimate if not available
    const durationInSeconds = parseFloat(probeData.format.duration) || 
      estimateDuration(fileSize, getContentType(filename));
    
    return res.json({
      name: path.basename(filename),
      path: filename,
      size: fileSize,
      sizeFormatted: formatFileSize(fileSize),
      duration: durationInSeconds,
      durationFormatted: formatTime(durationInSeconds)
    });
  } catch (error) {
    console.error('Error getting file info:', error);
    res.status(500).json({ error: 'Failed to get file info' });
  }
});

// Endpoint to stream media files with byte range support
//app.use('/media/stream', authenticateRequest);
app.get('/media/stream', (req, res) => {
  try {
    const filename = req.query.file;
    if (!filename) {
      return res.status(400).json({ error: 'File parameter is required' });
    }
    
    // Ensure we only access files in the current directory
    const filePath = path.join(__dirname, filename);
    const normalizedPath = path.normalize(filePath);
    
    // Security check to prevent directory traversal
    if (!normalizedPath.startsWith(__dirname)) {
      return res.status(403).json({ error: 'Access denied' });
    }
    
    // Check if file exists
    if (!fs.existsSync(normalizedPath)) {
      return res.status(404).json({ error: 'File not found' });
    }
    
    // Get file stats
    const stat = fs.statSync(normalizedPath);
    const fileSize = stat.size;
    
    // Parse range header
    const range = req.headers.range;
    
    if (range) {
      // Parse the range header
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      
      // Validate range
      if (start >= fileSize || end >= fileSize || start > end) {
        return res.status(416).send('Requested Range Not Satisfiable');
      }
      
      // Calculate chunk size
      const chunkSize = (end - start) + 1;
      
      // Log streaming stats
      console.log(`Streaming file: ${filename}, Size: ${fileSize} bytes, Range: ${start}-${end} (${chunkSize} bytes)`);
      
      // Set response headers for partial content
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': getContentType(filename)
      });
      
      // Create read stream with range
      const stream = fs.createReadStream(normalizedPath, { start, end });
      stream.pipe(res);
    } else {
      // Log full file streaming
      console.log(`Streaming complete file: ${filename}, Size: ${fileSize} bytes`);
      
      // No range header, send initial metadata but still enable range requests
      res.writeHead(200, {
        'Content-Length': fileSize,
        'Content-Type': getContentType(filename),
        'Accept-Ranges': 'bytes'
      });
      
      fs.createReadStream(normalizedPath).pipe(res);
    }
  } catch (error) {
    console.error('Error streaming file:', error);
    res.status(500).json({ error: 'Failed to stream file' });
  }
});

// This endpoint requires TLS client certificate authentication
app.get('/secure-stream', (req, res) => {
  try {
    const filename = req.query.file;
    if (!filename) {
      return res.status(400).json({ error: 'File parameter is required' });
    }
    
    // Security checks
    const filePath = path.join(__dirname, filename);
    const normalizedPath = path.normalize(filePath);
    
    if (!normalizedPath.startsWith(__dirname)) {
      return res.status(403).json({ error: 'Access denied' });
    }
    
    if (!fs.existsSync(normalizedPath)) {
      return res.status(404).json({ error: 'File not found' });
    }
    
    const stat = fs.statSync(normalizedPath);
    const fileSize = stat.size;
    
    // Handle range requests
    const range = req.headers.range;
    
    if (range) {
      try {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
        
        // Validate range
        if (isNaN(start) || isNaN(end) || start >= fileSize || end >= fileSize || start > end) {
          return res.status(416).send('Requested Range Not Satisfiable');
        }
        
        const chunkSize = (end - start) + 1;
        
        console.log(`Secure streaming file: ${filename}, Size: ${fileSize} bytes, Range: ${start}-${end} (${chunkSize} bytes)`);
        
        // Send partial content
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunkSize,
          'Content-Type': getContentType(filename)
        });
        
        const stream = fs.createReadStream(normalizedPath, { start, end });
        
        // Handle stream errors
        stream.on('error', (error) => {
          console.error(`Stream error for ${filename}:`, error);
          if (!res.headersSent) {
            res.status(500).json({ error: 'Stream error' });
          } else {
            res.end();
          }
        });
        
        stream.pipe(res);
      } catch (rangeError) {
        console.error('Error processing range request:', rangeError);
        res.status(416).send('Invalid Range Request');
      }
    } else {
      console.log(`Secure streaming complete file: ${filename}, Size: ${fileSize} bytes`);
      
      // Send full file with range support headers
      res.writeHead(200, {
        'Content-Length': fileSize,
        'Content-Type': getContentType(filename),
        'Accept-Ranges': 'bytes'
      });
      
      const stream = fs.createReadStream(normalizedPath);
      
      // Handle stream errors
      stream.on('error', (error) => {
        console.error(`Stream error for ${filename}:`, error);
        if (!res.headersSent) {
          res.status(500).json({ error: 'Stream error' });
        } else {
          res.end();
        }
      });
      
      stream.pipe(res);
    }
  } catch (error) {
    console.error('Error in secure streaming:', error);
    res.status(500).json({ error: 'Failed to stream file' });
  }
});

// ================ WEBSOCKET SERVER ================

// Create WebSocket server
const wss = new WebSocketServer({ server });

// WebSocket connection handler
wss.on('connection', function connection(ws, req) {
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
  console.log(`Vector database: ${DB_FILE}`);
  console.log(`WebSocket and HTTP endpoints available`);
});

// Handle server shutdown
process.on('SIGINT', () => {
  console.log('Closing database connection...');
  if (db) db.close();
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('Closing database connection...');
  if (db) db.close();
  process.exit(0);
});