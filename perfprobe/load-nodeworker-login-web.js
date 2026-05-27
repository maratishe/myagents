// npm install axios
import { Worker, isMainThread, parentPort, workerData } from 'worker_threads';
import axios from 'axios';
import { performance } from 'perf_hooks';
import fs from 'fs';
import path from 'path';
import os from 'os';

const CONFIG = {
  concurrency: process.env.CONCURRENCY || os.cpus().length,
  requestsPerWorker: process.env.REQUESTS || 50,
  targetUrl: process.env.URL || '',
  outfile: process.env.OUTFILE || 'raw.load-nodeworker-login-web.json'
};

if (isMainThread) {
  console.log(`Starting load test with ${CONFIG.concurrency} workers`);
  console.log(`Each worker will make ${CONFIG.requestsPerWorker} requests`);
  console.log(`Target URL: ${CONFIG.targetUrl}`);
  
  const results = [];
  let completedWorkers = 0;
  const testTimeout = setTimeout(() => {
    console.log('Test timed out after 60 seconds');
    process.exit(1);
  }, 300000);
  
  for (let i = 0; i < CONFIG.concurrency; i++) {
    
    let worker;
    try {
      worker = new Worker(new URL(import.meta.url), { 
        workerData: { workerId: i } 
      });
      
      // Add error handler for worker
      worker.on('error', (err) => {
        console.error(`Worker ${i} error:`, err);
        completedWorkers++;
        // Check if all workers completed even with some errors
        if (completedWorkers === CONFIG.concurrency) {
          // Process results as usual
        }
      });
    } catch (err) {
      console.error(`Failed to create worker ${i}:`, err);
      completedWorkers++;
    }
    
    worker.on('message', (message) => {
      results.push(message);
    });
    
    worker.on('exit', () => {
      completedWorkers++;
      console.log(`Worker ${i} completed. Total completed: ${completedWorkers} vs ${CONFIG.concurrency}`);
      if (completedWorkers == CONFIG.concurrency) {
        //clearTimeout(testTimeout);
        
        // All workers completed - analyze results
        console.log(`Test complete. Total requests: ${results.length}`);
        
        // Calculate statistics
        const rtts = results.map(r => r.rtt);
        const avgRtt = rtts.reduce((sum, val) => sum + val, 0) / rtts.length;
        const successRate = (results.filter(r => r.success).length / results.length) * 100;
        
        console.log(`Average RTT: ${avgRtt.toFixed(2)}ms`);
        console.log(`Success rate: ${successRate.toFixed(2)}%`);
        
        // Save results to file
        fs.writeFileSync(CONFIG.outfile, JSON.stringify(results, null, 2));
        process.exit(0);
      }
    });
  }
} else {
  // Worker code - each represents a client
  let result = {};
  const clientId = `worker-${workerData.workerId}`;
  console.log(`Worker ${workerData.workerId} starting request`);
  
  try {
    const startTime = performance.now();
    console.log(`Worker ${workerData.workerId} sending request`);
    const response = await axios.post(
      `${CONFIG.targetUrl}`, 
      { username: process.env.TEST_USERNAME || '', password: process.env.TEST_PASSWORD || '' },
      { 
        headers: { 
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        timeout: 120000 // 120 second timeout
      }
    );
    const endTime = performance.now();
    console.log(`Worker ${workerData.workerId} completed request, response status: ${response.status}`);

    result = {
      success: true,
      rtt: endTime - startTime,
      status: response.status,
      clientId,
    };
    console.log(`Worker ${workerData.workerId} created result object`);
  
  } catch (error) {
    console.error(`Worker ${workerData.workerId} request error:`, error.message);
    result = {
      success: false,
      error: error.message,
      clientId,
      timestamp: new Date().toISOString()
    };
    console.log(`Worker ${workerData.workerId} created error result object`);
  }
  
  // Send result back to parent - modified to use simpler approach
  console.log(`Worker ${workerData.workerId} attempting to send message to parent`);
  // sleep 100ms
  await new Promise(resolve => setTimeout(resolve, 100));
  parentPort.postMessage(result);
  console.log(`Worker ${workerData.workerId} message sent`);
  process.exit(0);
}