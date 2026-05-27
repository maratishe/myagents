// npm install autocannon
import autocannon from 'autocannon';
import fs from 'fs';

// Capture individual request RTTs
const allRequests = [];
const outfile = process.env.OUTFILE || 'raw.load.autocannon.login-web.100.json';

const TEST_USERNAME = process.env.TEST_USERNAME || '';
const TEST_PASSWORD = process.env.TEST_PASSWORD || '';

const instance = autocannon({
  url: process.env.URL || '',
  connections: parseInt(process.env.CONNECTIONS || 10),
  duration: parseInt(process.env.DURATION || 10),
  timeout: 300, // seconds
  requests: [
    {
      method: 'POST',
      path: '/spr/api/login/',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify({
        username: TEST_USERNAME,
        password: TEST_PASSWORD
      }),
    }
  ],
  // Per-connection customization
  setupClient: (client) => {
    client.on('response', (statusCode, resBytes, responseTime) => {
      allRequests.push({
        rtt: responseTime,
        status: statusCode,
        bytes: resBytes,
        timestamp: new Date().toISOString()
      });
    });
  }
}, (err, results) => {
  if (err) {
    console.error('Error:', err);
    return;
  }
  
  console.log('Summary:', results);
  
  // Write detailed RTT data to file
  fs.writeFileSync(outfile, JSON.stringify(allRequests, null, 2));
});

// Log progress to console
autocannon.track(instance, { renderProgressBar: true });