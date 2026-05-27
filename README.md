# myagents — Hanson Tutorial Demos

These are minimal demos accompanying the **Hanson tutorials**. Each project is intentionally tiny: just enough code to show the essential moving parts of one agent / integration pattern, with no production polish. Treat them as reference snippets, not finished apps.

All secrets are read from environment variables. Each subproject ships a `.env` file with dummy placeholders — copy it to `.env.local` (or export the vars in your shell) and fill in real keys locally. Never commit real keys.

## Projects

- **[flashcards/](flashcards/)** — Flashcard study app. Express + SQLite + Alpine.js UI. Uses OpenAI + openai embeddings to suggest semantically similar cards.

- **[multimedia/](multimedia/)** — Media-library API with similarity search. Express + SQLite + `sqlite-vss`, openai/OpenAI embeddings, WebSocket channel, audio file listing.

- **[multimedia/proxy/](multimedia/proxy/)** — Tiny HTTP reverse-proxy that fronts a remote media backend (single-file passthrough).

- **[network/](network/)** — Bare-bones Express CRUD demo: store and retrieve text from a local file. No LLM — just the auth + routing skeleton.

- **[vectorstore/](vectorstore/)** — Standalone semantic store. openai embeddings + `sqlite-vss` similarity search exposed as a small REST API.

- **[screenagent/](screenagent/)** — Screen-watching agent. PHP loop captures screenshots of travel/listing pages; OpenAI GPT-4o parses results and flags items matching a price/criteria filter.

- **[github/](github/)** — GitHub Actions agents:
  - `issue_new.js` / `issue_comment.js` — respond to issue events using OpenAI embeddings against an indexed repo.
  - `pr_review_claude.js` — Claude reviews pull-request diffs.
  - `pr_comment.js` — replies to PR comments with similarity-ranked context.
  - `runme-indexer.js` — builds the embedding index over the repo.
  - `mng_workflows.js` — manages workflow runs via the GitHub API.

- **[perfprobe/](perfprobe/)** — Performance-probing harness for a login-protected web app. Three drivers: `autocannon` (raw throughput), `puppeteer-loadtest` (browser-level), and a Node worker pool.

- **[functions.js](functions.js)** — Shared helpers used by several demos: DB bootstrap, auth middleware, openai/OpenAI embedding calls, vector-search wrappers.

## Running a project

```sh
cd <project>
npm install
# put real values in .env.local or export them in your shell
node server.js     # or manager.js — see each project's package.json
```

## Security note

These demos read everything sensitive from `process.env`. The committed `.env` files contain only dummy placeholders. If you fork and run, rotate any key you generate before sharing logs or screenshots.
