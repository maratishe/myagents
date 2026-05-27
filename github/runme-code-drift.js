// npm install axios
const axios = require('axios');
const fs = require('fs');
const path = require('path');

// Parse command line arguments - now using from/to dates
const [,, fromDate = '20240101', toDate = '20241231', repoFullName = process.env.GITHUB_REPOSITORY] = process.argv;

// GitHub API configuration
const PAT = process.env.PAT;
if (!PAT) {
  console.error("Error: GitHub PAT is required. Set the PAT environment variable.");
  process.exit(1);
}

const [repoOwner, repoName] = repoFullName ? repoFullName.split('/') : ['owner', 'repo'];

// Parse date strings (format: yyyymmdd) into Date objects
function parseDate(dateStr) {
  const year = dateStr.substring(0, 4);
  const month = dateStr.substring(4, 6);
  const day = dateStr.substring(6, 8);
  return new Date(`${year}-${month}-${day}T00:00:00Z`);
}

const fromDateObj = parseDate(fromDate);
const toDateObj = parseDate(toDate);

// Fixed list of application folders
const APP_FOLDERS = [
  '2.api',
  '4.backend',
  '5.frontend',
  '6.cronjob',
  '7.smartphone',
  '10.audio-file-transfer',
  '30.infra'
];

// GitHub API client
const github = axios.create({
  baseURL: 'https://api.github.com',
  headers: {
    'Authorization': `token ${PAT}`,
    'Accept': 'application/vnd.github.v3+json',
    'User-Agent': 'GitHub-PR-Activity-Analyzer'
  }
});

// Function to get all pull requests within date range
async function getPRsInDateRange(fromDate, toDate) {
  let allPRs = [];
  let page = 1;
  let hasNextPage = true;
  
  while (hasNextPage) {
    console.log(`Fetching PRs page ${page}...`);
    const response = await github.get(`/repos/${repoOwner}/${repoName}/pulls`, {
      params: {
        state: 'all', // Get both open and closed PRs
        sort: 'updated',
        direction: 'desc',
        per_page: 100,
        page: page
      }
    });
    
    if (response.data.length === 0) break;
    
    // Filter PRs within the date range
    const prsInRange = response.data.filter(pr => {
      const createdAt = new Date(pr.created_at);
      return createdAt >= fromDate && createdAt <= toDate;
    });
    
    // If the oldest PR on this page is newer than our fromDate, continue pagination
    const oldestPR = response.data[response.data.length - 1];
    const oldestDate = new Date(oldestPR.created_at);
    
    allPRs = [...allPRs, ...prsInRange];
    
    // Continue pagination if we have 100 results and the oldest is still newer than fromDate
    hasNextPage = response.data.length === 100 && oldestDate >= fromDate;
    page++;
    
    // Safety limit to avoid excessive API calls
    if (page > 15) break;
  }
  
  console.log(`Found ${allPRs.length} PRs in date range ${fromDate.toISOString().split('T')[0]} to ${toDate.toISOString().split('T')[0]}`);
  return allPRs;
}

// Get PR details including commits and files changed
async function getPRDetails(prNumber) {
  try {
    // Get the PR data
    const prResponse = await github.get(`/repos/${repoOwner}/${repoName}/pulls/${prNumber}`);
    const pr = prResponse.data;
    
    // Get the PR commits
    const commitsResponse = await github.get(`/repos/${repoOwner}/${repoName}/pulls/${prNumber}/commits`, {
      params: { per_page: 100 }
    });
    const commits = commitsResponse.data;
    
    // Get PR files
    const filesResponse = await github.get(`/repos/${repoOwner}/${repoName}/pulls/${prNumber}/files`, {
      params: { per_page: 100 }
    });
    const files = filesResponse.data;
    
    return {
      number: pr.number,
      title: pr.title,
      url: pr.html_url,
      state: pr.state,
      merged: pr.merged,
      created_at: pr.created_at,
      updated_at: pr.updated_at,
      merged_at: pr.merged_at,
      user: pr.user.login,
      base_branch: pr.base.ref,
      head_branch: pr.head.ref,
      commits: commits,
      files: files
    };
  } catch (error) {
    console.error(`Error fetching details for PR #${prNumber}:`, error.message);
    return null;
  }
}

// Function to determine which app a file belongs to
function getAppForFile(filePath) {
  if (!filePath) return null;
  
  for (const app of APP_FOLDERS) {
    if (filePath.includes(`/source/${app}/`)) {
      return app;
    }
  }
  return null; // File doesn't belong to any tracked app
}

// Function to calculate activity level
function calculateActivityLevel(additions, deletions, commitCount) {
  const totalChanges = additions + deletions;
  
  if (totalChanges === 0) return 'NONE';
  if (totalChanges < 100 || commitCount < 5) return 'LOW';
  if (totalChanges < 1000 || commitCount < 20) return 'MEDIUM';
  return 'HIGH';
}

// Analyze PRs and group changes by app
async function analyzePRActivity(prs) {
  console.log("\nSTAGE 1: Analyzing PR activity...");
  
  // Initialize app data tracking
  const appData = {};
  APP_FOLDERS.forEach(app => {
    appData[app] = {
      files: [],
      additions: 0,
      deletions: 0,
      prs: [],
      commits: [],
      lastActivityDate: null
    };
  });
  
  // Track PRs by app
  const prData = {};
  
  // Process PRs
  let prCounter = 1;
  for (const pr of prs) {
    console.log(`\nProcessing PR #${pr.number} (${prCounter}/${prs.length}): ${pr.title}`);
    prCounter++;
    
    const prDetails = await getPRDetails(pr.number);
    if (!prDetails) continue;
    
    // Track which apps are affected by this PR
    const affectedApps = new Set();
    const prAppsData = {};
    
    // Initialize PR data
    prData[pr.number] = {
      number: pr.number,
      title: pr.title,
      url: pr.html_url,
      state: pr.state,
      merged: pr.merged_at !== null,
      created_at: pr.created_at,
      user: pr.user.login,
      base_branch: pr.base ? pr.base.ref : null,
      head_branch: pr.head ? pr.head.ref : null,
      apps: {},
      totalAdditions: 0,
      totalDeletions: 0,
      commitCount: prDetails.commits ? prDetails.commits.length : 0
    };
    
    // Process file changes by app
    for (const file of prDetails.files || []) {
      const app = getAppForFile(file.filename);
      
      if (app) {
        affectedApps.add(app);
        
        // Update app stats
        if (!appData[app].files.includes(file.filename)) {
          appData[app].files.push(file.filename);
        }
        
        appData[app].additions += file.additions || 0;
        appData[app].deletions += file.deletions || 0;
        
        // Track app stats for this PR
        if (!prAppsData[app]) {
          prAppsData[app] = {
            files: [],
            additions: 0,
            deletions: 0
          };
        }
        
        prAppsData[app].additions += file.additions || 0;
        prAppsData[app].deletions += file.deletions || 0;
        prAppsData[app].files.push(file.filename);
        
        // Update PR totals
        prData[pr.number].totalAdditions += file.additions || 0;
        prData[pr.number].totalDeletions += file.deletions || 0;
      }
    }
    
    // Process commits for this PR
    for (const commit of prDetails.commits || []) {
      const commitSha = commit.sha;
      const shortSha = commitSha.substring(0, 10);
      const commitDate = new Date(commit.commit.author.date);
      
      // Add commit to all affected apps
      for (const app of affectedApps) {
        appData[app].commits.push({
          sha: commitSha,
          shortSha: shortSha,
          message: commit.commit.message,
          date: commit.commit.author.date,
          pr: pr.number
        });
        
        // Update last activity date
        if (!appData[app].lastActivityDate || commitDate > new Date(appData[app].lastActivityDate)) {
          appData[app].lastActivityDate = commit.commit.author.date;
        }
      }
    }
    
    // Add PR to affected apps
    for (const app of affectedApps) {
      appData[app].prs.push({
        number: pr.number,
        title: pr.title,
        url: pr.html_url,
        created_at: pr.created_at,
        merged_at: pr.merged_at,
        state: pr.state,
        additions: prAppsData[app].additions,
        deletions: prAppsData[app].deletions,
        files: prAppsData[app].files.length
      });
      
      // Add app stats to PR data
      prData[pr.number].apps[app] = {
        additions: prAppsData[app].additions,
        deletions: prAppsData[app].deletions,
        files: prAppsData[app].files.length
      };
    }
    
    // Log PR summary
    const appsAffected = Object.keys(prAppsData).join(', ') || 'none';
    console.log(`PR #${pr.number} affects apps: ${appsAffected}`);
    console.log(`Changes: +${prData[pr.number].totalAdditions}/-${prData[pr.number].totalDeletions} in ${prData[pr.number].commitCount} commits`);
  }
  
  // Sort PRs and commits by date (newest first)
  for (const app of APP_FOLDERS) {
    appData[app].prs.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    appData[app].commits.sort((a, b) => new Date(b.date) - new Date(a.date));
  }
  
  return { appData, prData };
}

// Generate text-based dashboard
function generateDashboard(appData, prData, fromDate, toDate) {
  const dateRange = `${fromDate.toISOString().split('T')[0]} to ${toDate.toISOString().split('T')[0]}`;
  let output = `# PR Activity Analysis\nTime period: ${dateRange}\n\n`;
  
  // Sort apps by total changes
  const sortedApps = Object.keys(appData).sort((a, b) => {
    const changesA = appData[a].additions + appData[a].deletions;
    const changesB = appData[b].additions + appData[b].deletions;
    return changesB - changesA;
  });
  
  // First, add a summary of all activity
  let totalPRs = new Set();
  let totalCommits = 0;
  let totalAdditions = 0;
  let totalDeletions = 0;
  
  for (const app of sortedApps) {
    appData[app].prs.forEach(pr => totalPRs.add(pr.number));
    totalCommits += appData[app].commits.length;
    totalAdditions += appData[app].additions;
    totalDeletions += appData[app].deletions;
  }
  
  output += `## Summary\n`;
  output += `|-- ${totalPRs.size} PRs with activity\n`;
  output += `|-- ${totalCommits} total commits\n`;
  output += `|-- ${totalAdditions} additions (+), ${totalDeletions} deletions (-)\n\n`;
  
  // Add details for each app
  for (const app of sortedApps) {
    const data = appData[app];
    
    // Skip apps with no changes
    if (data.prs.length === 0) continue;
    
    const activityLevel = calculateActivityLevel(data.additions, data.deletions, data.commits.length);
    
    output += `\n## App: ${app} (Activity: ${activityLevel})\n`;
    output += `|-- ${data.files.length} files changed, ${data.additions} additions(+), ${data.deletions} deletions(-)\n`;
    output += `|-- Latest activity: ${data.lastActivityDate ? new Date(data.lastActivityDate).toISOString().split('T')[0] : 'N/A'}\n`;
    output += `|-- Affected by ${data.prs.length} PRs and ${data.commits.length} commits\n`;
    
    // List most recent PRs
    const recentPRs = data.prs.slice(0, 5); // Show up to 5 most recent
    if (recentPRs.length > 0) {
      output += '|\n|-- Recent PRs:\n';
      recentPRs.forEach(pr => {
        const status = pr.state === 'closed' && pr.merged_at ? 'merged' : pr.state;
        output += `|   |-- [#${pr.number}](${pr.url}) \`${status}\`: ${pr.title}\n`;
        output += `|   |   +${pr.additions}/-${pr.deletions} in ${pr.files} files\n`;
      });
    }
    
    // List most recent commits
    const recentCommits = data.commits.slice(0, 5); // Show up to 5 most recent
    if (recentCommits.length > 0) {
      output += '|\n|-- Recent commits:\n';
      recentCommits.forEach(commit => {
        const shortMessage = commit.message.split('\n')[0];
        output += `|   |-- \`${commit.shortSha}\`: ${shortMessage} (PR #${commit.pr})\n`;
      });
    }
  }
  
  return output;
}

// Generate Graphviz DOT notation
function generateGraphviz(appData, prData, fromDate, toDate) {
  const dateRange = `${fromDate.toISOString().split('T')[0]} to ${toDate.toISOString().split('T')[0]}`;
  
  let dot = 'digraph PRActivity {\n';
  dot += '  rankdir=LR;\n';
  dot += '  node [fontname="Arial", fontsize=10];\n';
  dot += '  edge [fontname="Arial", fontsize=9];\n\n';
  
  // Title node
  dot += `  label="PR Activity: ${dateRange}";\n`;
  dot += '  labelloc="t";\n';
  dot += '  fontsize=16;\n\n';
  
  // Apps as main nodes
  dot += '  // Apps\n';
  for (const app of APP_FOLDERS) {
    const data = appData[app];
    
    if (data.prs.length === 0) continue;
    
    const activityLevel = calculateActivityLevel(data.additions, data.deletions, data.commits.length);
    let fillColor = activityLevel === 'HIGH' ? '#ffcccc' : activityLevel === 'MEDIUM' ? '#ffffcc' : '#ccffcc';
    
    dot += `  "${app}" [label="${app}\\n${data.prs.length} PRs, ${data.commits.length} commits", shape=box, style=filled, fillcolor="${fillColor}"];\n`;
  }
  dot += '\n';
  
  // Group PRs by their base branches
  const branchPRs = {};
  for (const prNum in prData) {
    const pr = prData[prNum];
    if (!pr.base_branch) continue;
    
    if (!branchPRs[pr.base_branch]) {
      branchPRs[pr.base_branch] = [];
    }
    branchPRs[pr.base_branch].push(pr);
  }
  
  // Add branch nodes and PR clusters
  for (const branch in branchPRs) {
    // Branch node
    dot += `  "branch_${branch}" [label="${branch}", shape=folder, style=filled, fillcolor=lightblue];\n`;
    
    // PR cluster for this branch
    dot += `  subgraph "cluster_${branch}" {\n`;
    dot += `    label="PRs targeting ${branch}";\n`;
    dot += '    style=rounded;\n';
    dot += '    color=gray;\n';
    
    // Add PR nodes
    for (const pr of branchPRs[branch]) {
      const status = pr.state === 'closed' && pr.merged ? 'merged' : pr.state;
      const statusColor = pr.merged ? 'green' : (pr.state === 'closed' ? 'red' : 'orange');
      
      dot += `    "PR_${pr.number}" [label="PR #${pr.number}\\n${pr.title.substring(0, 20)}${pr.title.length > 20 ? '...' : ''}\\n(${status})", `;
      dot += `shape=box, style=filled, fillcolor=white, color=${statusColor}, penwidth=2];\n`;
    }
    
    dot += '  }\n\n';
    
    // Connect branch to the PR nodes
    for (const pr of branchPRs[branch]) {
      dot += `  "branch_${branch}" -> "PR_${pr.number}" [style=dashed];\n`;
    }
  }
  
  dot += '\n';
  
  // Connect PRs to apps they modify
  dot += '  // PR to App relationships\n';
  for (const prNum in prData) {
    const pr = prData[prNum];
    
    for (const app in pr.apps) {
      const changes = pr.apps[app].additions + pr.apps[app].deletions;
      
      dot += `  "PR_${pr.number}" -> "${app}" [label="${changes} changes", `;
      dot += `penwidth=${Math.min(Math.log(changes) / 2, 5) || 1}];\n`;
    }
  }
  
  dot += '}\n';
  return dot;
}

// Generate Sankey diagram code
function generateSankey(appData, prData, fromDate, toDate) {
  const dateRange = `${fromDate.toISOString().split('T')[0]} to ${toDate.toISOString().split('T')[0]}`;
  
  // Create nodes and links for Sankey diagram
  const nodes = [];
  const links = [];
  
  // Maps for node indices
  const branchIndices = {};
  const prIndices = {};
  const appIndices = {};
  
  // Add branches first
  let nodeIndex = 0;
  const branches = new Set();
  
  // Collect all branch names
  for (const prNum in prData) {
    const pr = prData[prNum];
    if (pr.base_branch) branches.add(pr.base_branch);
  }
  
  // Add branch nodes
  for (const branch of branches) {
    nodes.push({ name: branch, type: 'branch' });
    branchIndices[branch] = nodeIndex++;
  }
  
  // Add PR nodes and links from branches
  for (const prNum in prData) {
    const pr = prData[prNum];
    const status = pr.merged ? 'merged' : pr.state;
    
    // Add PR node
    nodes.push({ 
      name: `#${pr.number}`,
      type: 'pr',
      title: pr.title,
      status: status
    });
    
    prIndices[pr.number] = nodeIndex++;
    
    // Link from branch to PR if we know the base branch
    if (pr.base_branch && branchIndices[pr.base_branch] !== undefined) {
      links.push({
        source: branchIndices[pr.base_branch],
        target: prIndices[pr.number],
        value: 1 // Fixed width for branch to PR
      });
    }
  }
  
  // Add app nodes
  for (const app of APP_FOLDERS) {
    if (appData[app].prs.length === 0) continue;
    
    nodes.push({ 
      name: app,
      type: 'app',
      prCount: appData[app].prs.length,
      commitCount: appData[app].commits.length
    });
    
    appIndices[app] = nodeIndex++;
  }
  
  // Add links from PRs to apps
  for (const prNum in prData) {
    const pr = prData[prNum];
    
    for (const app in pr.apps) {
      if (appIndices[app] === undefined) continue;
      
      const changes = pr.apps[app].additions + pr.apps[app].deletions;
      if (changes === 0) continue;
      
      links.push({
        source: prIndices[pr.number],
        target: appIndices[app],
        value: Math.max(changes / 10, 1) // Scale down large values, minimum 1
      });
    }
  }
  
  // Generate Sankey HTML page
  return `<!DOCTYPE html>
<html>
<head>
  <title>PR Activity Sankey Diagram</title>
  <script src="https://d3js.org/d3.v7.min.js"></script>
  <script src="https://unpkg.com/d3-sankey@0.12.3/dist/d3-sankey.min.js"></script>
  <style>
    body { font-family: Arial, sans-serif; margin: 0; padding: 20px; }
    .node rect { fill-opacity: 0.8; shape-rendering: crispEdges; }
    .node text { font-size: 12px; }
    .link { fill: none; stroke-opacity: 0.4; }
    h2 { text-align: center; }
  </style>
</head>
<body>
  <h2>PR Activity: ${dateRange}</h2>
  <div id="sankey_diagram"></div>
  <script>
  // Data
  const data = {
    nodes: ${JSON.stringify(nodes)},
    links: ${JSON.stringify(links)}
  };
  
  // Set up dimensions
  const width = 960;
  const height = 700;
  const margin = {top: 20, right: 20, bottom: 20, left: 20};
  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;
  
  // Create SVG
  const svg = d3.select("#sankey_diagram")
    .append("svg")
    .attr("width", width)
    .attr("height", height)
    .append("g")
    .attr("transform", "translate(" + margin.left + "," + margin.top + ")");
  
  // Set up Sankey generator
  const sankey = d3.sankey()
    .nodeWidth(15)
    .nodePadding(10)
    .extent([[0, 0], [innerWidth, innerHeight]]);
  
  // Generate layout
  const {nodes, links} = sankey({
    nodes: data.nodes.map(d => Object.assign({}, d)),
    links: data.links.map(d => Object.assign({}, d))
  });
  
  // Draw links
  svg.append("g")
    .selectAll("path")
    .data(links)
    .join("path")
    .attr("d", d3.sankeyLinkHorizontal())
    .attr("stroke", "#aaa")
    .attr("stroke-width", d => Math.max(1, d.width))
    .attr("fill", "none")
    .attr("class", "link");
  
  // Draw nodes
  const node = svg.append("g")
    .selectAll(".node")
    .data(nodes)
    .join("g")
    .attr("class", "node")
    .attr("transform", d => "translate(" + d.x0 + "," + d.y0 + ")");
  
  // Node rectangles with different colors based on type
  node.append("rect")
    .attr("height", d => d.y1 - d.y0)
    .attr("width", d => d.x1 - d.x0)
    .attr("fill", d => {
      if (d.type === 'branch') return "#66b3ff";      // Light blue for branches
      if (d.type === 'app') return "#99cc99";         // Green for apps
      if (d.type === 'pr') {
        // Different colors for PR status
        if (d.status === 'merged') return "#99ff99";  // Light green for merged
        if (d.status === 'closed') return "#ff9999";  // Light red for closed
        return "#ffcc99";                             // Orange for open
      }
      return "#cccccc";                               // Default gray
    });
  
  // Node labels
  node.append("text")
    .attr("x", d => d.x0 < innerWidth / 2 ? 6 + (d.x1 - d.x0) : -6)
    .attr("y", d => (d.y1 - d.y0) / 2)
    .attr("dy", "0.35em")
    .attr("text-anchor", d => d.x0 < innerWidth / 2 ? "start" : "end")
    .text(d => {
      if (d.type === 'app') return d.name + ` + '` (${d.prCount} PRs)`' + ` 
      return d.name;
    })
    .append("title")
    .text(d => {
      if (d.type === 'pr') return ` + '`PR ${d.name}: ${d.title} (${d.status})`' + ` 
      if (d.type === 'app') return` + ' `${d.name}: ${d.prCount} PRs, ${d.commitCount} commits`' + ` 
      return d.name;
    });
  </script>
</body>
</html>`;
}

// Main function
async function main() {
  try {
    console.log(`Analyzing PR activity from ${fromDateObj.toISOString().split('T')[0]} to ${toDateObj.toISOString().split('T')[0]}`);
    console.log(`Repository: ${repoOwner}/${repoName}`);
    console.log(`Applications to analyze: ${APP_FOLDERS.join(', ')}\n`);
    
    // Get PRs within date range
    const prsInRange = await getPRsInDateRange(fromDateObj, toDateObj);
    
    if (prsInRange.length === 0) {
      console.log(`\n⚠️ No PRs found in the date range.`);
      process.exit(1);
    }
    
    // Analyze the PR activity
    const { appData, prData } = await analyzePRActivity(prsInRange);
    
    // Generate outputs
    console.log('\nSTAGE 2: Generating reports...');
    
    const dashboard = generateDashboard(appData, prData, fromDateObj, toDateObj);
    const graphviz = generateGraphviz(appData, prData, fromDateObj, toDateObj);
    const sankey = generateSankey(appData, prData, fromDateObj, toDateObj);
    
    // Save outputs to files
    const fromDateStr = fromDate.replace(/\//g, '');
    const toDateStr = toDate.replace(/\//g, '');
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    
    const dashboardFile = `pr_activity_${fromDateStr}_${toDateStr}_${timestamp}.md`;
    const graphvizFile = `pr_activity_${fromDateStr}_${toDateStr}_${timestamp}.dot`;
    const sankeyFile = `pr_activity_${fromDateStr}_${toDateStr}_${timestamp}.html`;
    
    fs.writeFileSync(dashboardFile, dashboard);
    fs.writeFileSync(graphvizFile, graphviz);
    fs.writeFileSync(sankeyFile, sankey);
    
    // Print dashboard to console
    console.log('\nPR ACTIVITY DASHBOARD:');
    console.log(dashboard);
    
    console.log('\nOutputs saved to:');
    console.log(`- ${dashboardFile} (Text Dashboard)`);
    console.log(`- ${graphvizFile} (Graphviz DOT)`);
    console.log(`- ${sankeyFile} (Sankey Diagram)`);
    console.log('\nTo generate an image from the Graphviz file:');
    console.log(`  dot -Tpng ${graphvizFile} -o pr_activity_${fromDateStr}_${toDateStr}.png`);
    
  } catch (error) {
    console.error('Error:', error.message);
    if (error.response) {
      console.error('API Response:', error.response.data);
    }
    process.exit(1);
  }
}

// Run the script
main();