// npm install axios
const axios = require('axios');

// Parse command line arguments
const [,, repoFullName = process.env.GITHUB_REPOSITORY, prLimit = '50'] = process.argv;
const PR_LIMIT = parseInt(prLimit, 10);


// GitHub API configuration
const githubToken = process.env.PAT;
const [repoOwner, repoName] = repoFullName ? repoFullName.split('/') : ['owner', 'repo'];

// GitHub API client
const github = axios.create({
  baseURL: 'https://api.github.com',
  headers: {
    'Authorization': `token ${githubToken}`,
    'Accept': 'application/vnd.github.v3+json',
    'User-Agent': 'GitHub-PR-Reversion-Detector'
  }
});

// Function to get a limited number of PRs from a repository (with pagination)
async function getPRs(limit = 100) {
  let prs = [];
  let page = 1;
  
  while (prs.length < limit) {
    console.log(`Fetching PRs page ${page}...`);
    
    const response = await github.get(`/repos/${repoOwner}/${repoName}/pulls`, {
      params: {
        state: 'closed',
        sort: 'updated',
        direction: 'desc',
        per_page: 100,
        page: page
      }
    });
    
    const pagePRs = response.data.filter(pr => pr.merged_at); // Only include merged PRs
    prs = [...prs, ...pagePRs];
    
    if (pagePRs.length < 100 || prs.length >= limit) {
      break;
    }
    
    page++;
  }
  
  return prs.slice(0, limit);
}

// Function to get a PR's diff
async function getPRDiff(prNumber) {
  console.log(`Fetching diff for PR #${prNumber}...`);
  const url = `/repos/${repoOwner}/${repoName}/pulls/${prNumber}`;
  const response = await github.get(url, {
    headers: {
      'Accept': 'application/vnd.github.v3.diff'
    }
  });
  
  return response.data;
}

// Function to parse a git diff
function parseDiff(diffText) {
  const files = [];
  const diffLines = diffText.split('\n');
  
  let currentFile = null;
  let currentHunk = null;
  let inHeader = true;
  
  for (let i = 0; i < diffLines.length; i++) {
    const line = diffLines[i];
    
    // New file
    if (line.startsWith('diff --git')) {
      if (currentFile) {
        files.push(currentFile);
      }
      
      currentFile = {
        from: null,
        to: null,
        hunks: []
      };
      
      inHeader = true;
    }
    // File metadata
    else if (inHeader) {
      if (line.startsWith('--- ')) {
        currentFile.from = line.substring(4);
      }
      else if (line.startsWith('+++ ')) {
        currentFile.to = line.substring(4);
        currentFile.to = currentFile.to.replace('b/', ''); // Remove b/ prefix
      }
      // Hunk header
      else if (line.startsWith('@@')) {
        inHeader = false;
        
        currentHunk = {
          header: line,
          changes: []
        };
        
        currentFile.hunks.push(currentHunk);
      }
    }
    // Hunk content
    else {
      if (line.startsWith('@@')) {
        currentHunk = {
          header: line,
          changes: []
        };
        
        currentFile.hunks.push(currentHunk);
      }
      else if (currentHunk) {
        currentHunk.changes.push({
          type: line.startsWith('+') ? 'add' : 
                line.startsWith('-') ? 'del' : 'context',
          content: line.substring(1)
        });
      }
    }
  }
  
  // Add the last file if any
  if (currentFile) {
    files.push(currentFile);
  }
  
  return files;
}

// Check if a hunk in PR2 reverts a hunk in PR1
function isHunkReversion(hunk1, hunk2) {
  // Extract the actual changes (added and removed lines)
  const additions1 = hunk1.changes.filter(c => c.type === 'add').map(c => c.content);
  const deletions1 = hunk1.changes.filter(c => c.type === 'del').map(c => c.content);
  
  const additions2 = hunk2.changes.filter(c => c.type === 'add').map(c => c.content);
  const deletions2 = hunk2.changes.filter(c => c.type === 'del').map(c => c.content);
  
  // Check if PR2 adds what PR1 deleted
  const revertsDeletions = deletions1.some(line => additions2.includes(line));
  
  // Check if PR2 deletes what PR1 added
  const revertsAdditions = additions1.some(line => deletions2.includes(line));
  
  return revertsDeletions || revertsAdditions;
}

// Analyze if PR2 reverts changes from PR1 for a specific file
function detectReversions(file1, file2) {
  if (!file1.hunks || !file2.hunks) return false;
  
  let reversions = [];
  
  for (const hunk1 of file1.hunks) {
    for (const hunk2 of file2.hunks) {
      if (isHunkReversion(hunk1, hunk2)) {
        reversions.push({
          hunk1: hunk1,
          hunk2: hunk2
        });
      }
    }
  }
  
  return reversions.length > 0 ? reversions : false;
}

// Main function
async function main() {
  try {
    if (!githubToken) {
      console.error('Error: GitHub PAT is required. Set the PAT environment variable.');
      process.exit(1);
    }
    
    console.log(`Analyzing PRs in ${repoOwner}/${repoName} for code reversions...`);
    
    // Get PRs up to the limit
    const allPRs = await getPRs(PR_LIMIT);
    console.log(`Retrieved ${allPRs.length} PRs for analysis.`);
    
    if (allPRs.length === 0) {
      console.log('No PRs found in the repository.');
      process.exit(0);
    }
    
    // Select a random PR
    const randomIndex = Math.floor(Math.random() * allPRs.length);
    const selectedPR = allPRs[randomIndex];
    
    console.log(`Selected PR #${selectedPR.number}: ${selectedPR.title}`);
    console.log(`Created at: ${new Date(selectedPR.created_at).toLocaleString()}`);
    console.log(`URL: ${selectedPR.html_url}`);
    
    // Get the diff for the selected PR
    const diff = await getPRDiff(selectedPR.number);
    const parsedDiff = parseDiff(diff);
    
    console.log(`PR #${selectedPR.number} modified ${parsedDiff.length} files.`);
    
    // Calculate timestamp for selected PR
    const selectedTimestamp = new Date(selectedPR.created_at).getTime();
    
    // Prepare array of other PRs with their time difference
    const otherPRsWithTimeDiff = allPRs
      .filter(pr => pr.number !== selectedPR.number)
      .map(pr => ({
        ...pr,
        timeDiff: Math.abs(new Date(pr.created_at).getTime() - selectedTimestamp)
      }))
      .sort((a, b) => a.timeDiff - b.timeDiff);
    
    // Track reversions
    let reversionsFound = 0;
    
    // Process each file in the selected PR
    for (const file of parsedDiff) {
      const filename = file.to;
      console.log(`\nChecking file: ${filename}`);
      
      // Process other PRs in order of timestamp distance
      for (const otherPR of otherPRsWithTimeDiff) {
        if (reversionsFound >= 5) break; // Limit to 5 reversions
        
        try {
          const otherDiff = await getPRDiff(otherPR.number);
          const otherParsedDiff = parseDiff(otherDiff);
          
          // Find matching file in the other PR
          const matchingFile = otherParsedDiff.find(f => f.to === filename);
          
          if (matchingFile) {
            // Check for reversions
            const reversions = detectReversions(file, matchingFile);
            
            if (reversions) {
              reversionsFound++;
              const daysDiff = Math.floor(otherPR.timeDiff / (1000 * 60 * 60 * 24));
              
              console.log(`\n🔄 REVERSION DETECTED!`);
              console.log(`File: ${filename}`);
              console.log(`PR #${selectedPR.number} changes appear to be reverted in PR #${otherPR.number}: ${otherPR.title}`);
              console.log(`Time difference: ${daysDiff} days`);
              console.log(`PR URL: ${otherPR.html_url}`);
              
              // Print a sample of the reversion
              const firstReversion = reversions[0];
              console.log('\nOriginal change:');
              firstReversion.hunk1.changes.forEach(c => {
                const prefix = c.type === 'add' ? '+' : c.type === 'del' ? '-' : ' ';
                console.log(`${prefix}${c.content}`);
              });
              
              console.log('\nReverted in:');
              firstReversion.hunk2.changes.forEach(c => {
                const prefix = c.type === 'add' ? '+' : c.type === 'del' ? '-' : ' ';
                console.log(`${prefix}${c.content}`);
              });
            }
          }
        } catch (error) {
          console.error(`Error processing PR #${otherPR.number}:`, error.message);
        }
      }
    }
    
    if (reversionsFound === 0) {
      console.log(`\nNo clear reversions detected for PR #${selectedPR.number}.`);
    } else {
      console.log(`\nFound ${reversionsFound} potential code reversions.`);
    }
    
  } catch (error) {
    console.error('Error:', error.message);
    if (error.response) {
      console.error('API Response:', error.response.data);
    }
    process.exit(1);
  }
}

// Run the script
main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});