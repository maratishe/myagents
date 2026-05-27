// npm install axios
const axios = require('axios');

// Parse command line arguments
const [,, issueNumber, repoFullName] = process.argv;

// GitHub API configuration
const githubToken = process.env.PAT;
const [repoOwner, repoName] = repoFullName.split('/');

const github = axios.create({
  baseURL: 'https://api.github.com',
  headers: {
    'Authorization': `token ${githubToken}`,
    'Accept': 'application/vnd.github.v3+json',
    'User-Agent': 'GitHub-Issues-Bot'
  }
});

async function postWelcomeComment() {
  console.log(`Posting welcome comment to issue #${issueNumber} in ${repoFullName}`);
  
  // Welcome message with information about the /more command
  const welcomeMessage = `このIssueページには **「類似検索」** 機能があります。 \`/more\` コマンドを使って類似のIssueやPRを探せます。`;
  
  try {
    // Post comment to the issue
    await github.post(
      `/repos/${repoOwner}/${repoName}/issues/${issueNumber}/comments`,
      { body: welcomeMessage }
    );
    
    console.log('✅ Welcome comment posted successfully');
  } catch (error) {
    console.error('❌ Error posting welcome comment:', error.response?.data || error.message);
    process.exit(1);
  }
}

// Run the script
postWelcomeComment().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});