# Hive

**A self-hosted, local-first AI coworker workspace.** Hire specialized AI coworkers with Workday-style profiles and live scorecards, chat 1-on-1 or collaborate together in **Rooms** with `@mention` autocomplete and file attachments, watch live reasoning streams, and automate work privately on your machine. Run completely offline via [Ollama](https://ollama.com) with no account required, or connect native frontier cloud providers (Anthropic, OpenAI, Google Gemini) using your own API keys.

![local-first](https://img.shields.io/badge/local--first-AI-blue) ![node](https://img.shields.io/badge/node-%E2%89%A522-green) ![license](https://img.shields.io/badge/license-ISC-lightgrey)

[Website](https://santiagomode.github.io/hive/) · [Documentation](https://santiagomode.github.io/hive/docs/) · [Releases](https://github.com/SantiaGoMode/hive/releases)

![Hive v2.1 Workspace](docs/screenshots/v21-home.png)

---

## What is Hive?

Hive is a calm, focused workspace for running AI coworkers locally — structured around **4 core surfaces**:

1. **Home** — Prompt-first command bar, **Rooms** (group chats), and **Coworkers** (1-on-1 DMs + Workday-style profiles & live scorecards) inside a persistent 2-tier sidebar.
2. **Automations** — Recurring **Schedules** and secret-verified **Webhooks** that run coworkers unattended.
3. **Skills & MCP** — Connect external **MCP servers** (GitHub, Postgres, Slack, Filesystem), author reusable **Skills**, and inspect built-in tools.
4. **Settings** — **General** (appearance & system monitor), **Models & Providers** (local Ollama + native Anthropic, OpenAI, Gemini), and **Integrations** (Discord & Ngrok).

---

## Highlights

### Chief of Staff

Home opens with **Chief of Staff** selected. Pick a model with tool calling for the first message. The pinned sidebar entry reopens the latest conversation, and **+** starts a fresh thread. You can change the chief’s model, instructions and memory in its profile.

> Ask my writer to draft a launch announcement, spin up a temporary customer advocate to critique it, and bring me the revised version.

The chief can answer directly, assign work to existing coworkers, or run one-off specialists on its own model. Expand an assignment in chat to read the brief and response. Ask the chief to hire a permanent coworker when you want to reuse a role.

- Existing coworkers use their configured models, memory and work tools. A cloud coworker receives its assignment through its cloud provider, even if the chief runs locally.
- Temporary specialists have no saved profile or private workspace. They can use web search when the chief has it enabled. New permanent hires also get their own memory.
- Delegation runs inside a direct chat, one assignment at a time, with up to eight assignments and three hires per message. Workers cannot recursively delegate. Stop cancels the current run.

### 👤 Workday-Style Coworkers & Live Scorecards
![Coworker Profile](docs/screenshots/v21-profile.png)
- Hire from **8 curated starter roles** (Software Engineer, Code Reviewer, Research Analyst, Product Manager, Editorial Writer, Strategy & Data Analyst, Executive Assistant, QA & Security Engineer) or create custom coworkers from scratch.
- Toggle between **Chat** and **Profile** on any coworker to edit identity, working style, assigned model, and `MEMORY.md`, and track live performance metrics (conversations, DM & Room replies, tool calls, token volume, average tok/s, rooms, and schedules).
- Export and import coworkers cleanly via `.agent.json`.

### #️⃣ Rooms (Coworker Group Chats)
![Rooms Group Chat](docs/screenshots/v21-room.png)
- Bring multiple coworkers into shared rooms (`#engineering`, `#research`, `#product-launch`) right inside the Workspace sidebar.
- Inline **`@` mention autocomplete** (`↑`/`↓`/`Enter`/`Tab`) plus quick `All` / `@Name` target pills.
- **Drag-and-drop & paperclip attachments** (images + text/code/Markdown/JSON/CSV files up to 10 MB) shared cleanly with every coworker replying in the turn.
- **Organic coworker-to-coworker `@mention` handoffs** — when one coworker tags a teammate (`@Sam`), Hive queues them automatically with a `Tagged by …` indicator (capped cleanly at 2 hops so loops cannot occur).

### 🧠 Live Thinking & Editorial Chat
- Flat editorial responses on a calm neutral canvas with a floating unified composer and slide-out **Right Inspector** (`Threads`, live-editable `Memory`, and `Workspace` files).
- **Live Thinking panel** with streaming reasoning tokens, elapsed timer, active tool cards, and a per-chat `Thinking` toggle (auto-enabled for reasoning-capable models).
- Lossless SQLite transcripts (`chat_sessions` / `chat_messages` / `chat_rooms` / `chat_room_messages`) with automatic two-stage context compaction (micro-compaction at 65%, summary compaction at 80%).

### 🛠️ MCP-First Tools & Hardened Coding Sandboxes
- **Official `@modelcontextprotocol/sdk`** supporting `stdio` and Streamable HTTP (with SSE fallback), cursor pagination, live tool refresh, and scrubbed child environments.
- **Non-root Docker sandboxes** (`USER hive`, `--cap-drop=ALL`, `no-new-privileges`, `network=none` by default) equipped with Node 22, Python 3, `ripgrep`, `fd`, `jq`, and modern coding tools (`read_file` windowed, `edit_file` targeted diffs, `grep`, `glob`, `shell`, `run_python`).
- Every built-in and MCP tool call is enforced against the coworker's explicit tool allowlist.

### 🌐 Local-First + Native Frontier Cloud Models
- **Ollama (Offline)**: Browse, pull, load/unload, and delete local models inside **Settings → Models & Providers**.
- **Native Cloud Providers** via the [Vercel AI SDK](https://ai-sdk.dev) (zero LiteLLM or proxy layers):
  - **Anthropic (`anthropic/…`)**: Ephemeral prompt caching & extended thinking.
  - **OpenAI (`openai/…`)**: Reasoning models (`gpt-5*`, `o*`, `codex*`) with reasoning summaries.
  - **Google Gemini (`gemini/…`)**: Native `thinkingConfig` & thought preservation.

### ⏱️ Unified Automations
- **Schedules**: Recurring cron jobs targeting coworkers with durable run history and output logs.
- **Webhooks**: Secret-verified incoming endpoints projecting payload fields directly into coworker prompts with bounded concurrency.

---

## Architecture & Security

Hive is organized as a monorepo:
- **`client/`**: React 19, Vite, Tailwind CSS, and Zustand frontend.
- **`server/`**: Node.js, Express 5 backend with WebSocket (`ws`), Server-Sent Events, and `better-sqlite3`.
- **`desktop/`**: Electron 45 wrapper for signed & notarized macOS and Linux desktop builds.
- **`docs/`**: Jekyll documentation & landing site published automatically to `https://santiagomode.github.io/hive/`.
- **`scripts/`**: Offline harness evaluation (`eval-harness.js`), detached launching, and database recovery.

### Security Model
- **Local-First Secrets**: `~/.hive` is `0700` and `hive.db` is `0600`. API keys are masked in the UI or referenced via `env:NAME` (resolved only in memory at runtime).
- **Explicit Tool Allowlists & Sandboxing**: Per-coworker tool allowlists + non-root Docker containers with network disabled by default (`HIVE_SANDBOX_NETWORK=none`).
- **Authentication & Rate Limiting**: Protected by `HIVE_AUTH_TOKEN` (`~/.hive/auth_token`), strict origin checks, and mutating route rate limits.

---

## Getting Started

### Prerequisites
- [Node.js](https://nodejs.org) ≥ 22
- [Ollama](https://ollama.com) running locally (`ollama serve`) with at least one model pulled (e.g., `ollama pull qwen3:8b`).
- *(Optional)* [Docker](https://www.docker.com) for isolated non-root coding sandboxes.

### 1. Desktop App (Recommended)
Download the latest signed macOS (`.dmg`) or Linux (`.AppImage`/`.deb`) installer from [GitHub Releases](https://github.com/SantiaGoMode/hive/releases) or the [Download page](https://santiagomode.github.io/hive/download/).

### 2. From Source
```bash
git clone https://github.com/SantiaGoMode/hive.git
cd hive
npm install
npm install --prefix client
npm run dev
```
Open `http://localhost:5173` (or build for production with `npm run build && npm start` on `http://localhost:3001`).

### Ollama memory use

Hive keeps short text turns on a smaller context window when the configured
window is larger and the prompt, tool schemas, and output budget fit (`16,384`
tokens for MLX models; `8,192` tokens for local Ollama models on Macs with
32 GB of RAM or less) so concurrent models stay resident without unload/reload
thrashing. Longer requests, large CJK prompts, and image inputs keep the full
configured window. On Macs with 32 GB of RAM or less, Hive also asks local
Ollama to release idle MLX models after 30 seconds. The first message after an
idle period may take longer to start.

---

## Testing & Evaluation

```bash
npm test                     # Backend test suite
npm run test:client          # Frontend Vitest suite
npm run eval                 # Deterministic agent-harness evals
npm run eval -- --replay-db  # Audit saved SQLite transcripts
npm run test:ci              # Full tests, ESLint, and Vite production build
npm run test:stress          # Concurrent end-to-end workload with installed Chrome
```

The stress test starts an isolated Hive server and a local scripted Ollama endpoint
(pass `--live` to run against real local Ollama models). It runs 10 Chrome tabs
in one profile, 32 additional WebSocket chats, 12 scheduled jobs and 120
concurrent API reads. It checks streamed answers, saved conversations and
cross-tab notifications, and prints latency percentiles. It uses temporary
storage and requires no model download or provider keys in simulated mode.

---

## License

ISC License. See [package.json](package.json) for details.
