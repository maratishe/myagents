import express from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import https from 'https';
import http from 'http';

// Get current file directory with ESM support
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 80;
const RPORT = parseInt(process.env.RPORT || 8001);
// Backend host loaded from environment; see .env.example
const RHOST = process.env.RHOST || '';
const FILE = process.env.FILE || '';


// Add a simple endpoint to test direct connection to the backend
app.get('/afddbb10a6939/ping', (req, res) => {
  console.log('Testing direct connection to backend...');
  
  // Parse the backend URL correctly
  const url = new URL(RHOST);
  const options = {
    hostname: url.hostname,  // Extract just the hostname part
    port: url.port || RPORT,  // Use the port from the URL or fallback to RPORT
    path: '/spr/api/media/stream?file=' + FILE,
    method: 'HEAD',
    headers: {
      'Range': 'bytes=0-0'  // Just request the first byte to test
    }
  };
  
  console.log('Connection options:', options);
  
  // Use the appropriate protocol
  const requester = url.protocol === 'https:' ? https : http;
  
  const testReq = requester.request(options, (testRes) => {
    console.log('Backend test status:', testRes.statusCode);
    console.log('Backend test headers:', testRes.headers);
    
    res.json({
      status: testRes.statusCode,
      headers: testRes.headers,
      message: 'See server logs for full details'
    });
  });
  
  testReq.on('error', (error) => {
    console.error('Backend connection error:', error);
    res.status(500).json({ error: error.message });
  });
  
  testReq.end();
});


app.get('/afddbb10a6939/test-stream', (req, res) => {
  console.log('Testing audio stream from backend...');
  
  // Parse the backend URL
  const url = new URL(RHOST);
  const options = {
    hostname: url.hostname,
    port: url.port || RPORT,
    path: '/spr/api/media/stream?file=' + FILE,
    method: 'GET',
    headers: {
      // Request first 8KB to test actual streaming
      'Range': 'bytes=0-8191'
    }
  };
  
  console.log('Stream test options:', options);
  
  const requester = url.protocol === 'https:' ? https : http;
  
  const testReq = requester.request(options, (testRes) => {
    console.log('Stream test status:', testRes.statusCode);
    console.log('Stream test headers:', testRes.headers);
    
    // Set headers to pass through to client
    res.writeHead(testRes.statusCode, {
      'Content-Type': testRes.headers['content-type'] || 'audio/mpeg',
      'Content-Length': testRes.headers['content-length'],
      'Content-Range': testRes.headers['content-range'],
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*'
    });
    
    // Pipe the actual audio data to the client
    testRes.pipe(res);
  });
  
  testReq.on('error', (error) => {
    console.error('Stream test error:', error);
    res.status(500).json({ error: error.message });
  });
  
  testReq.end();
});

app.get('/afddbb10a6939/debug-headers', (req, res) => {
  res.json({
    requestHeaders: req.headers,
    info: 'Use this endpoint to inspect what headers are reaching the proxy'
  });
});

// Update the proxy middleware to handle cookies properly
const apiProxy = createProxyMiddleware({
  target: RHOST,
  pathRewrite: {
    '^/afddbb10a6939/media/stream': '/spr/api/media/stream', 
  },
  changeOrigin: true,
  secure: false,
  selfHandleResponse: false,
  logLevel: 'debug',
  // Remove cookieDomainRewrite since backend no longer sends cookies
  
  onProxyReq: (proxyReq, req, res) => {
    // Handle the file parameter
    if (!proxyReq.path.includes('file=') && req.query.file) {
      const separator = proxyReq.path.includes('?') ? '&' : '?';
      proxyReq.path += `${separator}file=${req.query.file}`;
      console.log(`Added missing file parameter: ${proxyReq.path}`);
    }
    
    // Remove any cookie headers from the request
    if (proxyReq.getHeader('cookie')) {
      proxyReq.removeHeader('cookie');
      console.log('Removed cookie header from request');
    }
    
    console.log('\n========== PROXY REQUEST ==========');
    console.log(`${req.method} ${req.url} → ${RHOST}${proxyReq.path}`);
    console.log('Query parameters:', req.query);
    
    // Log all request headers
    console.log('Request headers:');
    Object.keys(req.headers).forEach(header => {
      console.log(`  ${header}: ${req.headers[header]}`);
    });
    
    // Special attention to Range header
    if (req.headers.range) {
      console.log(`\nRANGE REQUEST: ${req.headers.range}`);
    }
  },
  

  selfHandleResponse: true,  // Change this to true
  
  // Add a custom response handler
  onProxyRes: function(proxyRes, req, res) {
    // Remove cookies
    delete proxyRes.headers['set-cookie'];
    delete proxyRes.headers['Set-Cookie'];
    
    // Set CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    
    // Copy all other headers from proxy response
    Object.keys(proxyRes.headers).forEach(function (key) {
      // Skip the cookie header
      if (key.toLowerCase() !== 'set-cookie') {
        res.setHeader(key, proxyRes.headers[key]);
      }
    });
    
    // Set proper status
    res.statusCode = proxyRes.statusCode;
    
    // Log what we're doing
    console.log(`Proxying ${req.method} ${req.url} → ${proxyRes.statusCode}`);
    
    // Pipe the response data through
    proxyRes.pipe(res);
  },
  
  onError: (err, req, res) => {
    console.error('Proxy error:', err);
    res.writeHead(500, {
      'Content-Type': 'text/plain',
    });
    res.end('Proxy error: ' + err.message);
  }
});

// Apply the proxy middleware
app.options('/afddbb10a6939/media/stream', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
  res.setHeader('Access-Control-Max-Age', '3600');
  res.sendStatus(204);
});
app.use('/afddbb10a6939/media/stream', apiProxy);

// Add logging middleware for all requests
app.use((req, res, next) => {
  console.log(`\n[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

// Root endpoint to serve HTML
app.get('/afddbb10a6939', (req, res) => {
  console.log('Serving HTML template...');
  
  // Read the HTML template file
  const htmlPath = path.join(__dirname, 'proxy.html');
  
  fs.readFile(htmlPath, 'utf8', (err, htmlContent) => {
    if (err) {
      console.error('Error reading HTML template:', err);
      return res.status(500).send('Error loading page');
    }
    
    // Replace the placeholder with the FILE value
    const renderedHtml = htmlContent.replace('{{FILE}}', FILE);
    console.log(`Template rendered with FILE=${FILE}`);
    
    // Send the rendered HTML
    res.send(renderedHtml);
  });
});

// Start the server
app.listen(PORT, () => {
  console.log(`Proxy server running on http://localhost:${PORT}`);
  console.log(`Backend target: ${RHOST}`);
  console.log(`File: ${FILE}`);
  console.log(`Debug endpoint: http://localhost:${PORT}/test-backend`);
});

// Handle global errors
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
});