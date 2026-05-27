// npm install puppeteer-loadtest axios
import axios from 'axios';
import { performance } from 'perf_hooks';

async function runTest() {
    const startTime = performance.now();
    const response = await axios.post(
        process.env.URL || '', 
        { username: process.env.TEST_USERNAME || '', password: process.env.TEST_PASSWORD || '' },
        { headers: { 
            'Content-Type': 'application/json',
            'Accept': 'application/json'
        }}
    )
    const endTime = performance.now();
    const rtt = endTime - startTime; // ms
    
    return {
        rtt,
        status: response.status,
        timestamp: new Date().toISOString()
    };
}

export default runTest;