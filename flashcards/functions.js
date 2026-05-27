import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenerativeAI } from '@google/generative-ai';
import Database from 'better-sqlite3';
import * as sqliteVss from 'sqlite-vss';
import OpenAI from 'openai';
import crypto from 'crypto';
import { promisify } from 'util';
import { readFile } from 'fs/promises';

// Get current file directory with ESM support
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Shared constants (all secrets loaded from environment; see .env.example)
export const AUTH_KEY = process.env.AUTH_KEY || '';
export const PORT = process.env.PORT || 8003;
export const DB_FILE = path.join(__dirname, 'store.db');

// OpenAI initialization
export const OPENAI_KEY = process.env.OPENAI_KEY || '';
export const GEMINI_KEY = process.env.GEMINI_KEY || '';
export const openai = new OpenAI({ apiKey: OPENAI_KEY });

// Initialize Google Generative AI
export const genAI = new GoogleGenerativeAI(GEMINI_KEY);

// Database instance
export const db = new Database(DB_FILE);

// Authentication middleware
export function authenticateRequest(req, res, next) {
  const authKey = req.headers['auth-key'];
  if (!authKey || authKey !== AUTH_KEY) {
    return res.status(401).json({ error: 'Unauthorized access' });
  }
  next();
}

// Initialize SQLite database with VSS extension
export function initializeDatabase() {
  // Ensure directory exists
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  
  // Load VSS extension
  try {
    sqliteVss.load(db);
  }
  catch (error) {
    console.error('Error loading SQLite VSS extension:', error);
    throw error;
  }
  console.log('Loaded SQLite VSS extension');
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
}

// Helper function to embed text using Google's Generative AI
export async function embedText(text) {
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
export async function embedTextOpenAI(text) {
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
export function arrayToBuffer(array) {
  const buffer = Buffer.alloc(array.length * 4); // 4 bytes per float
  for (let i = 0; i < array.length; i++) {
    buffer.writeFloatLE(array[i], i * 4);
  }
  return buffer;
}

// Convert Buffer back to JavaScript array
export function bufferToArray(buffer) {
  const result = [];
  for (let i = 0; i < buffer.length; i += 4) {
    result.push(buffer.readFloatLE(i));
  }
  return result;
}

// Core function for storing text with embedding
export async function storeTextWithEmbedding(text, tags = "", json = {}, useOpenAI = false) {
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
export async function searchSimilarText(question, limit = 5, tags = null, useOpenAI = false) {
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

// Initialize database and export it
export function setupDatabase() {
  try {
    initializeDatabase();
    console.log('Database successfully initialized');
  } catch (error) {
    console.error('Error initializing database:', error);
    throw error;
  }
}

// Get the database instance
export function getDatabase() {
  return db;
}

// Close database connection
export function closeDatabase() {
  if (db) {
    db.close();
    console.log('Database connection closed');
  }
}



//////
/// flashcards-specific functionality
//////

export async function calculateFileMd5(filePath) {
  try {
    const data = await readFile(filePath);
    return crypto.createHash('md5').update(data).digest('hex');
  } catch (error) {
    console.error(`Error calculating MD5 for ${filePath}:`, error);
    throw error;
  }
}

export function ensureQuestionsTable() {
  // Check if table exists
  const tableExists = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='questions'"
  ).get();
  
  if (!tableExists) {
    console.log('Creating questions table...');
    
    // Create the questions table
    db.exec(`
      CREATE TABLE IF NOT EXISTS questions (
        id INTEGER PRIMARY KEY,
        img_md5s TEXT NOT NULL,
        text TEXT NOT NULL,
        image TEXT,
        answer TEXT,
        embedding BLOB NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    
    // Create vector index for questions
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS questions_vss USING vss0 (
        embedding(1536)
      )
    `);
    
    console.log('Questions table created successfully');
  }
  
  return tableExists !== undefined;
}

// Store flashcard data
export async function storeFlashcard(textCardData, imageCardData, answerData) {
  // Ensure questions table exists
  ensureQuestionsTable(db);
  
  // Calculate MD5 hashes for images
  const md5s = [];
  
  if (textCardData.imagePath) {
    const textImageMd5 = await calculateFileMd5(path.join(__dirname, textCardData.imagePath));
    md5s.push(textImageMd5);
  }
  
  if (imageCardData && imageCardData.imagePath) {
    const supportingImageMd5 = await calculateFileMd5(path.join(__dirname, imageCardData.imagePath));
    md5s.push(supportingImageMd5);
  }
  
  const img_md5s = md5s.join(' ');
  
  // Check if a flashcard with these images already exists
  const existing = db.prepare('SELECT id FROM questions WHERE img_md5s = ?').get(img_md5s);
  if (existing) {
    throw new Error('A flashcard with these images already exists');
  }
  
  // Prepare image data (if any)
  let imageBase64 = '';
  if (imageCardData && imageCardData.imagePath) {
    const imagePath = path.join(__dirname, imageCardData.imagePath);
    const imageBuffer = fs.readFileSync(imagePath);
    imageBase64 = imageBuffer.toString('base64');
  }
  
  // Get embedding for the text
  const embeddingArray = await embedTextOpenAI(textCardData.text);
  const embeddingBuffer = arrayToBuffer(embeddingArray);
  
  // Store in database
  const insertFlashcard = db.prepare(
    'INSERT INTO questions (img_md5s, text, image, answer, embedding) VALUES (?, ?, ?, ?, ?)'
  );
  
  const insertVector = db.prepare(
    'INSERT INTO questions_vss (rowid, embedding) VALUES (?, ?)'
  );
  
  // Execute transaction
  const flashcardId = db.transaction(() => {
    const info = insertFlashcard.run(
      img_md5s, 
      textCardData.text, 
      imageBase64, 
      answerData.toString(),
      embeddingBuffer
    );
    insertVector.run(info.lastInsertRowid, embeddingBuffer);
    return info.lastInsertRowid;
  })();
  
  console.log(`Successfully stored flashcard (id: ${flashcardId})`);
  return { 
    status: 'success', 
    id: flashcardId
  };
}

