import fs from 'fs';
import path from 'path';
import { ChartJSNodeCanvas } from 'chartjs-node-canvas';
import { markdownTable } from 'markdown-table';

// Parse raw data files and aggregate by 'where' parameter
async function processRawFiles() {
    const directory = '.';
    const files = fs.readdirSync(directory)
    .filter(file => file.startsWith('raw.load.') && file.endsWith('.json'));
    
    console.log(`Found ${files.length} raw data files to process`);
    
    let allData = [];
    
    // Process each file
    for (const file of files) {
        const filePath = path.join(directory, file);
        console.log(`Processing ${file}...`);
        
        // Parse file name to extract method, where, concurrency
        const parts = file.split('.');
        if (parts.length < 5) continue;
        
        const method = parts[2];
        const where = parts[3];
        const concurrencyStr = parts[4];
        
        // Only process nodeworker and autocannon files
        if (method !== 'nodeworker' && method !== 'autocannon') {
            console.log(`  Skipping ${method} (not nodeworker or autocannon)`);
            continue;
        }
        
        const concurrency = parseInt(concurrencyStr, 10);
        if (isNaN(concurrency)) continue;
        
        try {
            const rawData = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            
            // Sort by RTT and add sequence number
            const processedEntries = rawData
            .filter(entry => entry && typeof entry.rtt === 'number')
            .sort((a, b) => a.rtt - b.rtt)
            .map((entry, index) => ({
                ...entry,
                seqno: index + 1,
                method,
                where,
                concurrency
            }));
            
            allData = allData.concat(processedEntries);
            console.log(`  Processed ${processedEntries.length} entries`);
        } catch (err) {
            console.error(`  Error processing ${file}:`, err.message);
        }
    }
    
    // Group data by 'where'
    const whereGroups = {};
    for (const item of allData) {
        if (!whereGroups[item.where]) {
            whereGroups[item.where] = [];
        }
        whereGroups[item.where].push(item);
    }
    
    // Save aggregated data files and create reports
    for (const where of Object.keys(whereGroups)) {
        const whereData = whereGroups[where];
        const outputFile = `cooked.${where}.json`;
        
        fs.writeFileSync(outputFile, JSON.stringify(whereData, null, 2));
        console.log(`Saved aggregated data to ${outputFile}`);
        
        await createReport(whereData, where);
    }
}

// Calculate statistics for a dataset
function calculateStats(data) {
    if (!data || data.length === 0) {
        return { min: 0, avg: 0, var: 0, max: 0 };
    }
    
    const rtts = data.map(entry => entry.rtt);
    const min = Math.min(...rtts);
    const max = Math.max(...rtts);
    const sum = rtts.reduce((a, b) => a + b, 0);
    const avg = sum / rtts.length;
    
    // Calculate variance
    const variance = rtts.reduce((acc, val) => acc + Math.pow(val - avg, 2), 0) / rtts.length;
    
    // Convert variance to log10, handling the case where variance is 0 or very small
    const logVariance = variance <= 0 ? 0 : parseFloat(Math.log10(variance).toFixed(2));
    
    return {
        min: Math.round(min),
        avg: Math.round(avg),
        var: logVariance, // Changed to log10 value with 2 decimal places
        max: Math.round(max)
    };
}

// Create a statistics table in markdown format
function createStatsTable(data) {
    // Get unique methods and concurrencies
    const methods = [...new Set(data.map(entry => entry.method))].sort();
    const concurrencies = [...new Set(data.map(entry => entry.concurrency))]
    .sort((a, b) => a - b);
    
    // Create table header
    const tableData = [
        ['Method / Concurrency', ...concurrencies.map(c => c.toString())]
    ];
    
    // Create rows for each method
    for (const method of methods) {
        const row = [method];
        
        for (const concurrency of concurrencies) {
            const filteredData = data.filter(
                entry => entry.method === method && entry.concurrency === concurrency
            );
            
            const stats = calculateStats(filteredData);
            row.push(`${stats.min}..${stats.avg}(${stats.var})..${stats.max}`);
        }
        
        tableData.push(row);
    }
    
    return markdownTable(tableData);
}

// Create chart comparing methods
async function createChart(data, where, outputPath) {
    const width = 800;
    const height = 600;
    
    const chartJSNodeCanvas = new ChartJSNodeCanvas({
        width, 
        height,
        backgroundColour: 'white'
    });
    
    // Get unique methods and concurrencies
    const methods = [...new Set(data.map(entry => entry.method))].sort();
    const concurrencies = [...new Set(data.map(entry => entry.concurrency))]
    .sort((a, b) => a - b);
    
    // Colors for different methods
    const colors = ['rgb(75, 192, 192)', 'rgb(255, 99, 132)', 'rgb(54, 162, 235)'];
    
    // Function to calculate density distribution
    function calculateDensity(dataPoints) {
        if (dataPoints.length === 0) return [];
        
        // Calculate log10(1+value) for each RTT
        const logValues = dataPoints.map(point => Math.log10(1 + point.rtt));
        
        // Find min and max for binning
        const minLog = Math.floor(Math.min(...logValues) * 4) / 4; // Round down to nearest 0.25
        const maxLog = Math.ceil(Math.max(...logValues) * 4) / 4;  // Round up to nearest 0.25
        
        // Create bins at 0.25 intervals
        const bins = {};
        for (let bin = minLog; bin <= maxLog + 0.01; bin += 0.25) { // Add small buffer for rounding errors
            bins[bin.toFixed(2)] = 0;
        }
        
        // Count values in each bin
        logValues.forEach(val => {
            const binVal = Math.floor(val * 4) / 4; // Quantize to 0.25 bins
            const binKey = binVal.toFixed(2);
            bins[binKey] = (bins[binKey] || 0) + 1;
        });
        
        // Convert counts to density percentages
        const totalCount = dataPoints.length;
        const densityData = Object.entries(bins).map(([bin, count]) => ({
            x: parseFloat(bin),
            y: (count / totalCount) * 100 // Convert to percentage
        })).sort((a, b) => a.x - b.x);
        
        return densityData;
    }
    
    // Create datasets for each method and concurrency
    const datasets = [];
    methods.forEach((method, methodIndex) => {
        concurrencies.forEach(concurrency => {
            const filteredData = data.filter(entry => 
                entry.method === method && entry.concurrency === concurrency
            );
            
            if (filteredData.length > 0) {
                const densityData = calculateDensity(filteredData);
                
                // Calculate opacity based on concurrency (concurrency/1000)
                const opacity = 0.2 + 0.8 * concurrency / 1000;
                
                // Get the base color
                const baseColor = colors[methodIndex % colors.length];
                
                // Convert RGB color to RGBA with calculated opacity
                const rgbValues = baseColor.match(/\d+/g);
                const rgbaColor = `rgba(${rgbValues[0]}, ${rgbValues[1]}, ${rgbValues[2]}, ${opacity.toFixed(2)})`;
                
                datasets.push({
                    label: `${method} (${concurrency})`,
                    data: densityData,
                    borderColor: rgbaColor,
                    backgroundColor: 'transparent',
                    pointRadius: 0,
                    borderWidth: 2, // Slightly increased for better visibility with opacity
                    tension: 0.4, // Makes the line curved for better visualization
                    fill: false
                });
            }
        });
    });
    
    // Configure the chart
    const configuration = {
        type: 'line',
        data: {
            datasets
        },
        options: {
            plugins: {
                title: {
                    display: true,
                    text: `RTT Density Distribution for ${where}`,
                    font: {
                        size: 16
                    }
                },
                legend: {
                    position: 'top'
                },
                tooltip: {
                    callbacks: {
                        label: function(context) {
                            return `${context.dataset.label}: ${context.parsed.y.toFixed(1)}% at log₁₀(1+RTT)=${context.parsed.x}`;
                        }
                    }
                }
            },
            scales: {
                x: {
                    type: 'linear',
                    title: {
                        display: true,
                        text: 'log₁₀(1+RTT)'
                    }
                },
                y: {
                    title: {
                        display: true,
                        text: 'Density (%)'
                    },
                    min: 0
                }
            }
        }
    };
    
    // Generate the chart image
    const image = await chartJSNodeCanvas.renderToBuffer(configuration);
    fs.writeFileSync(outputPath, image);
    
    console.log(`Chart saved to ${outputPath}`);
}

// Create full report with table and chart
async function createReport(data, where) {
    console.log(`Creating report for '${where}'...`);
    
    // Create statistics table
    const statsTable = createStatsTable(data);
    
    // Create chart
    const chartPath = `cooked.${where}.png`;
    await createChart(data, where, chartPath);
    
    // Create markdown report
    const markdownContent = `# Performance Test Report for '${where}'
    
## About
    
parameters
 - probing methods
    - **nodeworker**: Node.js worker threads as clients
        - only one request per worker
        - all workers start (as much as possible) at the same time
    - **autocannon**: Autocannon HTTP benchmarking tool
        - **continuous load** model, **XY** concurrent threads are kept running for **YZ** seconds  
 - parameters
    - **where**: The target URL or endpoint or function, ex. **login-web**, **GET-dailyreports**, etc.
    - **concurrency**: Number of concurrent requests
    - **rtt**: Round-trip time in milliseconds, time from request sent to response received → Y axis in the chart
        - a **120s** timeout is used on reuqests so some requests may fail in which case RTT is not recorded
        - **success** is the rat of successful requests, only timeouts on requests can cause failures
        - NOTE: no actual failures exist in data (timeout never exceeded)
    - **seqno**: Sequence number of the request in the test run → X axis in the chart
    
    
## Statistics Table
This table shows RTT statistics in the format: **min** .. **avg** ( **variance** as log10(1+v)) .. **max** (all values in **ms** )
    
${statsTable}
    
## Performance Chart
The chart below shows the distribution of RTT values sorted from lowest to highest:
    
![RTT Distribution for ${where}](${chartPath})
`;
    
    const markdownPath = `cooked.${where}.md`;
    fs.writeFileSync(markdownPath, markdownContent);
    
    console.log(`Report saved to ${markdownPath}`);
}

// Main function
async function main() {
    try {
        console.log('Starting performance data analysis...');
        await processRawFiles();
        console.log('Analysis completed successfully!');
    } catch (err) {
        console.error('Error during analysis:', err);
        process.exit(1);
    }
}

// Execute main function
main();