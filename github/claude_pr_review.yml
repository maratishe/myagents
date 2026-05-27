// npm install axios @anthropic-ai/sdk
const axios = require('axios');
const { Anthropic } = require('@anthropic-ai/sdk');
const fs = require('fs');

// Command line arguments with defaults for local testing
const [,, 
  prNumber = "1", 
  repo = process.env.REPO || "owner/repo", 
  prTitle = "some id", 
  prBody = `some description text`,
] = process.argv;

// Environment variables (no defaults; see .env.example)
const PAT = process.env.PAT || '';
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';
const PROMPT_FILE = process.env.PROMPT_FILE || 'claude_review_prompt.txt';

const headers = {
  'Authorization': `Bearer ${PAT}`,
  'Accept': 'application/vnd.github.v3+json'
};

const anthropic = new Anthropic({
  apiKey: ANTHROPIC_API_KEY,
});


async function getDiff() {
  try {
    const url = `https://api.github.com/repos/${repo}/pulls/${prNumber}`;
    console.log(`Fetching diff directly from GitHub API: ${url}`);
    
    // Use the GitHub API with the diff media type to get the diff directly
    const diffRes = await axios.get(url, {
      headers: {
        ...headers,
        'Accept': 'application/vnd.github.v3.diff'  // Special header to request diff format
      }
    });
    
    return diffRes.data;
  } catch (error) {
    console.error("Error fetching diff:", error.message);
    console.error("Response status:", error.response?.status);
    console.error("Response data:", error.response?.data);
    throw error;
  }
}

async function getPromptTemplate() {
  try {
    console.log(`Reading prompt template from file: ${PROMPT_FILE}`);
    return fs.readFileSync(PROMPT_FILE, 'utf8');
  } catch (error) {
    console.error("Error reading prompt file:", error.message);
    throw error;
  }
}

async function sendToClaude(promptText) {
  console.log("Sending request to Claude API using official SDK...");
  try {
    const response = await anthropic.messages.create({
      model: "claude-3-7-sonnet-20250219", 
      max_tokens: 1000,
      temperature: 0.3,
      messages: [
        {
          role: "user",
          content: promptText
        }
      ]
    });
    
    return response.content[0].text;
  } catch (error) {
    console.error("Claude API error:", error.message);
    if (error.response) {
      console.error("Error details:", error.response.data);
    }
    throw error;
  }
}

async function postComment(markdownReply) {
  console.log(`Posting comment to PR #${prNumber} in repo ${repo}`);
  const url = `https://api.github.com/repos/${repo}/issues/${prNumber}/comments`;
  await axios.post(url,
    { body: markdownReply },
    { headers }
  );
}

(async () => {
  try {
    console.log("Starting PR review process...");
    
    const diff = await getDiff();
    console.log(`Fetched diff (${diff.length} characters)`);
    
    const promptTemplate = await getPromptTemplate();
    console.log("Fetched prompt template");

    const filledPrompt = promptTemplate
      .replace('${PR_TITLE}', prTitle)
      .replace('${PR_BODY}', prBody)
      .replace('${GIT_DIFF}', diff);

    // for debugging, dump to a local temp.txt
    fs.writeFileSync('temp_prompt.txt', filledPrompt);
    // Remove this line to allow script to continue execution
    // if (1) return;

    console.log("Sending prompt to Claude...");
    const reply = await sendToClaude(filledPrompt);

    // add a comment about the "/more" slash commant (in Japanese)
    const replyWithNote = reply + "\n\n*記述の内容で類似検索を行うのには、コメントに `/more` と返信してください。*";

    console.log("Posting comment to PR...");
    await postComment(replyWithNote);
    
    console.log("✅ Claude PR comment posted successfully.");
  } catch (err) {
    console.error("❌ Error:", err.response?.data || err.message);
    process.exit(1);
  }
})();