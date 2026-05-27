// npm install express body-parser better-sqlite3 sqlite-vss @google/generative-ai cors hnswlib-node ws
import express from 'express';
import bodyParser from 'body-parser';
import path from 'path';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';
import * as sqliteVss from 'sqlite-vss';
import cors from 'cors';
import OpenAI from 'openai';
import { GoogleGenerativeAI } from '@google/generative-ai';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import http from 'http';
import { exec } from 'child_process';
import { promisify } from 'util';

const execPromise = promisify(exec);

// Import functions and constants from functions.js
import { 
  authenticateRequest,
  setupDatabase,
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

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'client.html'));
});

// Initialize database
try {
  setupDatabase();
} catch (error) {
  console.error('Error initializing database:', error);
  process.exit(1);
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