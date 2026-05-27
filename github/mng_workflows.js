// npm install axios
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const axios = require('axios');

// Target repo loaded from environment; see .env.example
const REPO_OWNER = process.env.REPO_OWNER || '';
const REPO_NAME = process.env.REPO_NAME || '';


const TEMP_DIR = 'temprepo';
const ACTIVITY_THRESHOLD_MONTHS = 6;

// Parse command line arguments
const args = process.argv.slice(2);
let isDryRun = true; // Default to dry run
let mode = 'add'; // add versus remove
let workflowFile = ''; 

// Parse arguments
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--wet-mode') {
    isDryRun = false;
  } else if (args[i] === '--mode' && args[i+1]) {
    mode = args[i+1].toLowerCase();
    i++;
    if (mode !== 'add' && mode !== 'remove') {
      console.error("Error: Mode must be 'add' or 'remove'");
      process.exit(1);
    }
  } else if (args[i] === '--file' && args[i+1]) {
    workflowFile = path.resolve(args[i+1]);
    i++;
  }
}

// Validate workflow file argument
if (!workflowFile) {
  console.error("Error: Workflow file must be specified with --file argument");
  process.exit(1);
}

// Check if file exists for 'add' mode
if (mode === 'add' && !fs.existsSync(workflowFile)) {
  console.error(`Error: Source workflow file '${workflowFile}' not found.`);
  process.exit(1);
}

const PAT = process.env.PAT || '';

// GitHub API client
const github = axios.create({
  baseURL: 'https://api.github.com',
  headers: {
    'Authorization': `token ${PAT}`,
    'Accept': 'application/vnd.github.v3+json'
  }
});


async function fileExistsInBranch(owner, repo, path, branch) {
  try {
    console.log(`Checking if ${path} exists in branch ${branch} via API...`);
    const url = `/repos/${owner}/${repo}/contents/${path}?ref=${branch}`;
    
    await github.get(url);
    console.log(`File ${path} exists in branch ${branch}`);
    return true; // File exists if no error was thrown
  } catch (error) {
    if (error.response && error.response.status === 404) {
      console.log(`File ${path} does not exist in branch ${branch}`);
      return false; // File doesn't exist
    }
    
    // For other errors, log but continue with the traditional method
    console.error(`Error checking if file exists in branch ${branch}:`, error.message);
    console.log('Falling back to repository clone method');
    return null; // Return null to indicate we couldn't determine
  }
}


function runCommand(command, options = {}) {
  try {
    // For repository operations, execute even in dry run mode
    const isRepoOperation = options.isRepoOperation || false;
    
    if (isDryRun && options.skipInDryRun && !isRepoOperation) {
      console.log(`[DRY RUN] Would execute: ${command}`);
      return '';
    }
    
    if (isDryRun && !isRepoOperation) {
      console.log(`[DRY RUN] Executing: ${command}`);
    }
    
    return execSync(command, { encoding: 'utf8', ...options });
  } catch (error) {
    console.error(`Command failed: ${command}`);
    console.error(error.message);
    if (options.continueOnError) return '';
    process.exit(1);
  }
}


// Helper function to run shell commands
async function main() {
  console.log(`${isDryRun ? '[DRY RUN]' : '[WET MODE]'} Starting workflow ${mode} operation for ${REPO_OWNER}/${REPO_NAME}`);
  console.log(`Workflow file: ${workflowFile}`);

  try {
    // For repository operations, execute even in dry run mode
    const isRepoOperation = options.isRepoOperation || false;
    
    if (isDryRun && options.skipInDryRun && !isRepoOperation) {
      console.log(`[DRY RUN] Would execute: ${command}`);
      return '';
    }
    
    if (isDryRun && !isRepoOperation) {
      console.log(`[DRY RUN] Executing: ${command}`);
    }
    
    return execSync(command, { encoding: 'utf8', ...options });
  } catch (error) {
    console.error(`Command failed: ${command}`);
    console.error(error.message);
    if (options.continueOnError) return '';
    process.exit(1);
  }
}


// Get date from X months ago
function getDateMonthsAgo(months) {
  const date = new Date();
  date.setMonth(date.getMonth() - months);
  return date;
}



// Main function
async function main() {
  console.log(`${isDryRun ? '[DRY RUN]' : '[WET MODE]'} Starting workflow ${mode} operation for ${REPO_OWNER}/${REPO_NAME}`);
  console.log(`Workflow file: ${workflowFile}`);

  // Add these arrays to track branch status
  const branchesWithFile = [];
  const branchesWithoutFile = [];
  const branchesProcessed = [];
  const branchesSkipped = [];
  const branchesError = [];

  try {
    // STEP 1: Identify all branches meeting criteria
    console.log('Fetching branches...');
    
    // Implement pagination for branches
    let allBranches = [];
    let page = 1;
    let hasNextPage = true;
    
    while (hasNextPage) {
      console.log(`Fetching branches page ${page}...`);
      const branchesResponse = await github.get(`/repos/${REPO_OWNER}/${REPO_NAME}/branches`, {
        params: {
          per_page: 100,  // Max allowed by GitHub API
          page: page
        }
      });
      
      // Add branches from this page
      allBranches = [...allBranches, ...branchesResponse.data];
      
      // Check if there are more pages
      if (branchesResponse.data.length < 100) {
        hasNextPage = false;
      } else {
        page++;
      }
    }
    
    const branches = allBranches.map(branch => branch.name);
    console.log(`Found ${branches.length} branches across ${page} pages.`);

    // Filter branches with recent activity
    console.log('Checking branch activity...');
    const activityThreshold = getDateMonthsAgo(ACTIVITY_THRESHOLD_MONTHS);
    
    const activeBranches = [];
    for (const branch of branches) {
      try {
        // Get the latest commit for the branch
        const commitsResponse = await github.get(`/repos/${REPO_OWNER}/${REPO_NAME}/commits`, {
          params: {
            sha: branch,
            per_page: 1
          }
        });
        
        if (commitsResponse.data.length > 0) {
          const latestCommit = commitsResponse.data[0];
          const commitDate = new Date(latestCommit.commit.author.date);
          
          if (commitDate >= activityThreshold) {
            activeBranches.push({
              name: branch,
              lastCommitDate: commitDate
            });
          }
        }
      } catch (error) {
        console.error(`Error checking activity for branch ${branch}:`, error.message);
      }
    }
    
    console.log(`Found ${activeBranches.length} active branches in the last ${ACTIVITY_THRESHOLD_MONTHS} months.`);

    // STEP 2: Process each active branch
    const workflowFileName = path.basename(workflowFile);
    // Path to the workflow file in GitHub repository
    const workflowFilePath = `.github/workflows/${workflowFileName}`;
    
    for (const branch of activeBranches) {
      console.log('');
      console.log(`Processing branch: ${branch.name} (last commit: ${branch.lastCommitDate.toISOString().split('T')[0]})`);
      
      // Quick check if the file exists using GitHub API
      const fileExists = await fileExistsInBranch(REPO_OWNER, REPO_NAME, workflowFilePath, branch.name);
      
      // Track branch status based on API check
      if (fileExists === true) {
        branchesWithFile.push(branch.name);
      } else if (fileExists === false) {
        branchesWithoutFile.push(branch.name);
      }
      
      // Determine if we should process this branch
      let shouldSkip = false;
      
      if (mode === 'add' && fileExists === true) {
        console.log(`Branch ${branch.name}: Workflow file ${workflowFileName} already exists (verified via API), skipping`);
        branchesSkipped.push(branch.name);
        shouldSkip = true;
      } else if (mode === 'remove' && fileExists === false) {
        console.log(`Branch ${branch.name}: Workflow file ${workflowFileName} does not exist (verified via API), skipping`);
        branchesSkipped.push(branch.name);
        shouldSkip = true;
      }
      
      if (shouldSkip) {
        continue;
      }
      
      // If in dry run mode, just report what would happen but don't clone
      if (isDryRun) {
        if (mode === 'add') {
          console.log(`Branch ${branch.name}: Would add workflow file ${workflowFileName}`);
        } else if (mode === 'remove') {
          console.log(`Branch ${branch.name}: Would remove workflow file ${workflowFileName}`);
        }
        branchesProcessed.push(branch.name);
        continue;
      }
      
      // Only clone repository if in WET mode and we need to make changes
      console.log(`Need to ${mode} workflow file in branch ${branch.name}, proceeding with repository operations`);
      
      // Clean up temp directory
      if (fs.existsSync(TEMP_DIR)) {
        console.log(`Cleaning up temp directory: ${TEMP_DIR}`);
        runCommand(`rm -Rf ${TEMP_DIR}`, { isRepoOperation: true });
        if (fs.existsSync(TEMP_DIR)) {
          console.error(`Error: Failed to remove temp directory ${TEMP_DIR}`);
          process.exit(1);
        }
      }
      
      // Create temp directory
      fs.mkdirSync(TEMP_DIR, { recursive: true });
      fs.chmodSync(TEMP_DIR, 0o777);
      if (!fs.existsSync(TEMP_DIR)) {
        console.error(`Error: Failed to create temp directory ${TEMP_DIR}`);
        process.exit(1);
      }
      
      // Clone repository
      console.log(`Cloning repository for branch ${branch.name}...`);
      runCommand(
        `git clone https://${PAT}@github.com/${REPO_OWNER}/${REPO_NAME}.git ${TEMP_DIR}`, 
        { isRepoOperation: true }
      );
      
      // check size of the cloned repo
      const duOutput = runCommand(`du -sh ${TEMP_DIR}`, { isRepoOperation: true });
      const size = duOutput.split('\t')[0];
      const sizeno = parseFloat(size);
      const sizeunit = size.replace(sizeno, '').trim();
      console.log(`Cloned repository size: ${size} which is [${sizeno}] + [${sizeunit}]`);
      if (!sizeno) {
        console.error(`Error: Unable to determine size of cloned repository.`);
        process.exit(1);
      }

      // Checkout branch
      console.log(`Checking out branch ${branch.name}...`);
      runCommand(`cd ${TEMP_DIR} && git checkout ${branch.name}`, { isRepoOperation: true });
      
      // Configure git identity
      runCommand(`cd ${TEMP_DIR} && git config user.name "GitHub Workflow Updater"`, { isRepoOperation: true });
      runCommand(`cd ${TEMP_DIR} && git config user.email "noreply@github.com"`, { isRepoOperation: true });
      
      const workflowDir = path.join(TEMP_DIR, '.github', 'workflows');
      const targetPath = path.join(workflowDir, workflowFileName);
      
      // Verify file existence locally (as a safeguard)
      const localFileExists = fs.existsSync(targetPath);
      
      if (mode === 'add') {
        // Double-check that file doesn't exist locally
        if (localFileExists) {
          console.log(`Branch ${branch.name}: Workflow file ${workflowFileName} already exists locally, skipping`);
          // Update tracking if API check was inconclusive
          if (!branchesWithFile.includes(branch.name)) {
            branchesWithFile.push(branch.name);
          }
          branchesSkipped.push(branch.name);
        } else {
          // Add workflow file
          // Ensure .github/workflows directory exists
          fs.mkdirSync(workflowDir, { recursive: true });
          fs.chmodSync(workflowDir, 0o777);
          if (!fs.existsSync(workflowDir)) {
            console.error(`Error: Failed to create directory ${workflowDir}`);
            process.exit(1);
          }

          // Copy workflow file
          fs.copyFileSync(workflowFile, targetPath);
          fs.chmodSync(targetPath, 0o777);
          if (!fs.existsSync(targetPath)) {
            console.error(`Error: Failed to copy workflow file to ${targetPath}`);
            process.exit(1);
          }
          
          // Commit and push changes
          runCommand(`cd ${TEMP_DIR} && git add .github/workflows/${workflowFileName}`, { continueOnError: true });
          runCommand(`cd ${TEMP_DIR} && git commit -m "Added workflow ${workflowFileName}"`, { continueOnError: true });
          runCommand(`cd ${TEMP_DIR} && git push origin ${branch.name}`, { continueOnError: true });
          console.log(`Branch ${branch.name}: Added workflow file ${workflowFileName}`);
          branchesProcessed.push(branch.name);
          
          // Update tracking - branch now has file
          if (!branchesWithFile.includes(branch.name)) {
            branchesWithFile.push(branch.name);
          }
          // Remove from without file list if it was there
          const withoutIndex = branchesWithoutFile.indexOf(branch.name);
          if (withoutIndex > -1) {
            branchesWithoutFile.splice(withoutIndex, 1);
          }
        }
      } else if (mode === 'remove') {
        // Double-check that file exists locally
        if (!localFileExists) {
          console.log(`Branch ${branch.name}: Workflow file ${workflowFileName} does not exist locally, skipping`);
          // Update tracking if API check was inconclusive
          if (!branchesWithoutFile.includes(branch.name)) {
            branchesWithoutFile.push(branch.name);
          }
          branchesSkipped.push(branch.name);
        } else {
          // Remove the file
          fs.unlinkSync(targetPath);
          if (fs.existsSync(targetPath)) {
            console.error(`Error: Failed to remove workflow file ${targetPath}`);
            process.exit(1);
          }
          
          // Commit and push changes
          runCommand(`cd ${TEMP_DIR} && git add -u .github/workflows/${workflowFileName}`, { continueOnError: true });
          runCommand(`cd ${TEMP_DIR} && git commit -m "Remove workflow: ${workflowFileName}"`, { continueOnError: true });
          runCommand(`cd ${TEMP_DIR} && git push origin ${branch.name}`, { continueOnError: true });
          console.log(`Branch ${branch.name}: Removed workflow file ${workflowFileName}`);
          branchesProcessed.push(branch.name);
          
          // Update tracking - branch no longer has file
          const withIndex = branchesWithFile.indexOf(branch.name);
          if (withIndex > -1) {
            branchesWithFile.splice(withIndex, 1);
          }
          // Add to without file list if not there
          if (!branchesWithoutFile.includes(branch.name)) {
            branchesWithoutFile.push(branch.name);
          }
        }
      }

      // Remove temp directory after each branch operation
      if (fs.existsSync(TEMP_DIR)) {
        runCommand(`rm -Rf ${TEMP_DIR}`, { isRepoOperation: true });
      }
      if (fs.existsSync(TEMP_DIR)) {
        console.error(`Error: Failed to remove temp directory ${TEMP_DIR}`);
        process.exit(1);
      }
    }
    
    // Clean up temp directory after all operations (just in case)
    if (fs.existsSync(TEMP_DIR)) {
      runCommand(`rm -rf ${TEMP_DIR}`, { isRepoOperation: true });
    }


    // Print summary based on operation mode
    console.log('');
    console.log('\n==== SUMMARY ====');
    console.log(`Total branches examined: ${activeBranches.length}`);
    console.log(`Branches processed: ${branchesProcessed.length}`);
    console.log(`Branches skipped: ${branchesSkipped.length}`);
    
    if (mode === 'add') {
      console.log('\nBranches WITHOUT the workflow file:');
      if (branchesWithoutFile.length === 0) {
        console.log('  None - workflow exists in all branches');
      } else {
        branchesWithoutFile.forEach(branch => console.log(`  - ${branch}`));
      }
    } else if (mode === 'remove') {
      console.log('\nBranches WITH the workflow file:');
      if (branchesWithFile.length === 0) {
        console.log('  None - workflow does not exist in any branches');
      } else {
        branchesWithFile.forEach(branch => console.log(`  - ${branch}`));
      }
    }
    
    console.log('\nWorkflow operation completed successfully!');
    
    if (isDryRun) {
      console.log('This was a dry run. No changes were made.');
      console.log('Run with --wet-mode to apply changes.');
    }
    
  } catch (error) {
    console.error('An error occurred:', error.message);
    if (error.response) {
      console.error('API Response:', error.response.data);
    }
    process.exit(1);
  }
}

// Run the script
main();