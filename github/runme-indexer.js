// npm install @octokit/rest openai sqlite3
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs").promises;
const sqlite3 = require("sqlite3");
const OpenAI = require("openai");
const { Octokit } = require("@octokit/rest");

const {
  OPENAI_API_KEY,
  SUMMARY_MODEL = "gpt-4.1-mini",
  EMBEDDING_MODEL = "text-embedding-3-large",
  GITHUB_TOKEN,
  REPO,
  PR_NUMBER,
  DB_PATH = "own.db",
  REPORT_JSON = "report.json",
  TOPK = "3",
} = process.env;

if (!OPENAI_API_KEY) throw new Error("Missing OPENAI_API_KEY");
if (!GITHUB_TOKEN) throw new Error("Missing GITHUB_TOKEN");
if (!REPO || !PR_NUMBER) throw new Error("Missing REPO/PR_NUMBER envs");

const [owner, repo] = REPO.split("/");
const topK = parseInt(TOPK, 10) || 3;

const openai = new OpenAI({ apiKey: OPENAI_API_KEY });
const octokit = new Octokit({ auth: GITHUB_TOKEN });

function hash(str) {
  return crypto.createHash("sha256").update(str).digest("hex");
}

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}
function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
  });
}
function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });
}

async function ensureDb(dbPath) {
  if (!fs.existsSync(dbPath)) {
    const fh = await fsp.open(dbPath, "w");
    await fh.close();
  }
  const db = new sqlite3.Database(dbPath);
  await run(db, "PRAGMA journal_mode=WAL");
  await run(
    db,
    `CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY,
      chunk_hash TEXT UNIQUE,
      repo TEXT,
      pr_number INTEGER,
      file_path TEXT,
      hunk_index INTEGER,
      content_norm TEXT,
      created_at TEXT
    )`
  );
  await run(
    db,
    `CREATE TABLE IF NOT EXISTS embeddings (
      chunk_id INTEGER PRIMARY KEY,
      model TEXT,
      dim INTEGER,
      created_at TEXT,
      vec_json TEXT,
      FOREIGN KEY(chunk_id) REFERENCES chunks(id)
    )`
  );
  await run(db, `CREATE INDEX IF NOT EXISTS idx_chunks_path ON chunks(file_path, created_at)`);
  return db;
}

function normalizePatch(patch) {
  // Keep +/- lines and minimal context; strip trailing spaces for stability
  return patch
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .join("\n");
}

async function getPrFiles(owner, repo, pr) {
  const files = [];
  let page = 1;
  while (true) {
    const res = await octokit.pulls.listFiles({
      owner,
      repo,
      pull_number: pr,
      per_page: 100,
      page,
    });
    files.push(...res.data);
    if (res.data.length < 100) break;
    page += 1;
  }
  return files;
}

async function embedText(input) {
  const res = await openai.embeddings.create({
    model: EMBEDDING_MODEL,
    input,
  });
  return res.data[0].embedding;
}

function cosine(a, b) {
  let dot = 0,
    na = 0,
    nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i],
      y = b[i];
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb) || 1;
  return dot / denom;
}

async function main() {
  const db = await ensureDb(DB_PATH);

  // Collect PR file patches
  const prNumber = parseInt(PR_NUMBER, 10);
  const prFiles = await getPrFiles(owner, repo, prNumber);
  const touched = prFiles.filter((f) => !!f.patch && f.patch.length > 0);

  // Simple summary context
  const bulletLines = touched.map((f) => `- ${f.filename} (+${f.additions}/-${f.deletions})`);
  const simpleContext = [`PR #${PR_NUMBER} in ${owner}/${repo}`, `Files changed: ${touched.length}`, ...bulletLines].join("\n");

  // Insert & embed (treat entire patch per file as one chunk initially)
  const now = new Date().toISOString();
  const newChunkIds = [];

  for (const file of touched) {
    const content_norm = normalizePatch(file.patch);
    const chunk_hash = hash(`${file.filename}\n${content_norm}`);
    const existing = await get(db, "SELECT id FROM chunks WHERE chunk_hash = ?", [chunk_hash]);

    let chunkId;
    if (!existing) {
      const ins = await run(
        db,
        `INSERT INTO chunks (chunk_hash, repo, pr_number, file_path, hunk_index, content_norm, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [chunk_hash, REPO, PR_NUMBER, file.filename, 0, content_norm, now]
      );
      chunkId = ins.lastID;

      const vec = await embedText(content_norm);
      await run(
        db,
        `INSERT INTO embeddings (chunk_id, model, dim, created_at, vec_json)
         VALUES (?, ?, ?, ?, ?)`,
        [chunkId, EMBEDDING_MODEL, vec.length, now, JSON.stringify(vec)]
      );
    } else {
      chunkId = existing.id;
      const emb = await get(db, "SELECT chunk_id FROM embeddings WHERE chunk_id = ?", [chunkId]);
      if (!emb) {
        const vec = await embedText(content_norm);
        await run(
          db,
          `INSERT INTO embeddings (chunk_id, model, dim, created_at, vec_json)
           VALUES (?, ?, ?, ?, ?)`,
          [chunkId, EMBEDDING_MODEL, vec.length, now, JSON.stringify(vec)]
        );
      }
    }

    newChunkIds.push({ chunkId, path: file.filename });
  }

  // Prepare historical vectors (exclude current PR)
  const historyRows = await all(
    db,
    `SELECT c.id as chunk_id, c.file_path, c.pr_number, e.dim, e.vec_json
     FROM chunks c
     JOIN embeddings e ON e.chunk_id = c.id
     WHERE CAST(c.pr_number AS TEXT) != ?`,
    [String(PR_NUMBER)]
  );
  const history = historyRows.map((r) => ({
    chunk_id: r.chunk_id,
    file_path: r.file_path,
    pr_number: r.pr_number,
    vec: JSON.parse(r.vec_json),
  }));

  // Similarity for each new chunk
  const fileToMatches = {};
  for (const n of newChunkIds) {
    const row = await get(
      db,
      `SELECT c.file_path, e.vec_json
       FROM chunks c JOIN embeddings e ON e.chunk_id = c.id
       WHERE c.id = ?`,
      [n.chunkId]
    );
    const curVec = JSON.parse(row.vec_json);

    const scored = [];
    for (const h of history) {
      if (!h.vec) continue;
      const score = cosine(curVec, h.vec);
      scored.push({ score, chunk_id: h.chunk_id, file_path: h.file_path, pr_number: h.pr_number });
    }
    scored.sort((a, b) => b.score - a.score);
    const top = scored.slice(0, topK);

    const matches = top.map((m) => ({
      score: m.score,
      link_text: `PR #${m.pr_number} • ${m.file_path}`,
      link: `https://github.com/${owner}/${repo}/pull/${m.pr_number}`,
      rationale: "Similar patch content",
    }));

    if (!fileToMatches[row.file_path]) fileToMatches[row.file_path] = [];
    fileToMatches[row.file_path].push(...matches);
  }

  // Model-generated PR summary (fallback to deterministic text on error)
  let summaryText;
  try {
    const completion = await openai.chat.completions.create({
      model: SUMMARY_MODEL,
      messages: [
        { role: "system", content: "You are a senior code reviewer. Summarize pull request changes in one short paragraph and 3-5 bullets." },
        { role: "user", content: simpleContext },
      ],
      max_tokens: 250,
      temperature: 0.2,
    });
    summaryText = completion.choices?.[0]?.message?.content?.trim();
  } catch (e) {
    summaryText = `This PR touches ${touched.length} files:\n${bulletLines.join("\n")}`;
  }

  const stats = {
    files: touched.length,
    chunks: newChunkIds.length,
    tokens: 0,
  };

  const similarity = {
    files: Object.entries(fileToMatches).map(([p, matches]) => ({ path: p, matches })),
  };

  const report = { summary: { text: summaryText, stats }, similarity };
  await fsp.writeFile(REPORT_JSON, JSON.stringify(report, null, 2), "utf8");
  console.log("Report written to", REPORT_JSON);

  db.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
