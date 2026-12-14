# Hive

**A self-hosted, local-first AI agent command center.** Build a durable Staff of specialists, deploy agents, run multi-agent missions, chain pipelines, and schedule autonomous work — all on your machine. Run completely offline via [Ollama](https://ollama.com) with no account required, or integrate cloud models (Anthropic, OpenAI, Gemini) securely using your own API keys.

![local-first](https://img.shields.io/badge/local--first-AI-blue) ![node](https://img.shields.io/badge/node-%E2%89%A522-green) ![license](https://img.shields.io/badge/license-ISC-lightgrey)

[Website](https://santiagomode.github.io/hive/) · [Documentation](https://santiagomode.github.io/hive/docs/) · [Releases](https://github.com/SantiaGoMode/hive/releases)

![Hive dashboard](<docs/screenshots/1. Agents Tab  - Home.png>)

---

## What is Hive?

Hive is a unified command center for running AI agents locally. Instead of relying on a single monolithic LLM chat window, Hive lets you create a fleet of distinct **agents**, each with its own designated model, custom system prompt, specific toolsets, and persistent memory.

With Hive, you can:
- **Build a Staff**: Maintain durable specialist profiles with roles, personalities, prompts, model preferences, skills, tools, memory, performance history, and improvement suggestions.
- **Chat** seamlessly with any agent (includes real-time streaming, tool use, and file attachments).
- **Run Colony Missions**: Deploy multi-agent teams seeded from recipes (e.g., PM → Designer → Developer) orchestrated automatically to achieve complex goals.
- **Build Pipelines**: Chain agents together sequentially or concurrently to process data continuously.
- **Schedule Autonomous Work**: Use natural language to set up cron jobs for agents to execute routines automatically.
- **Manage Tools via MCP**: Integrate any external tool or API using the Model Context Protocol (MCP).
- **Integrate Webhooks**: Trigger agent pipelines from external services.
- **Use a Hive-native interface**: bee/hive branding, a custom packaged app icon, and honey-accented UI defaults.

Hive prioritizes your privacy and security. Run completely offline with Ollama, or connect native frontier cloud providers (Anthropic, OpenAI, Gemini) directly using local SQLite secrets or `env:NAME` environment references — with strict per-agent tool allowlists and non-root Docker sandboxes.

---

## Features

### 👥 Staff
- Create durable specialists with a name, role, personality, system prompt, preferred model, skills, tools, and memory.
- Seed Staff automatically from Colony recipe roles or create custom profiles for your organization.
- Create and synchronize durable agents from Staff profiles.
- Match proven Staff members to Colony roles using recipe fit, skills, memory, and handoff history.
- Review suggestions derived from tool errors, workarounds, blockers, user feedback, and rejected handoffs.
- Inspect performance metrics, scorecards, interactions, and run history for every specialist.

### 🤖 Custom Agents (Workday for Agents)
- Create specialized agents with real names, roles, first-class **personality & working style**, models, skills, tool groups, and persistent memory.
- Real-time WebSocket streaming chat with reasoning/thinking disclosures, markdown support, and lossless SQLite transcripts.
- Two-stage automatic context compaction (micro-compaction + summary compaction) and head+tail tool-result budgeting for long sessions.
- File attachments (text and images).
- Persistent per-agent memory (`MEMORY.md`) maintained across sessions.
- Export and import agents cleanly via `.agent.json` files.

### 🏢 Colony (Multi-Agent Missions)
- Launch focused starter teams (**Development Team**, **Code Review Crew**, **Research Mission**, **Business Strategy Crew**) or open-ended **Custom Auto** missions.
- An automated orchestrator plans steps, delegates tasks via `ask_agent`, and verifies completion against real workspace/git state.
- Writable missions run in isolated `git worktree` checkouts instead of mutating your live working tree; read-only missions (like Code Review) enforce read-only mounts and fan-in review handoffs.
- Features a shared blackboard, handoff ledger, periodic lease reaper for durable job recovery, and a live log of every tool call and inter-agent message.

### ⛓️ Pipelines
- Chain agents where each step's output feeds directly into the next.
- Execute steps sequentially or in parallel.
- Live Server-Sent Events (SSE) streaming with step-by-step progress, timing, and automated retries.

### ⏱️ Schedules & Webhooks
- Schedule agent tasks using standard cron syntax or a natural-language preset picker.
- Track historical runs, including last-output and error logs.
- Trigger agents from inbound webhooks, projecting request context directly into the agent's prompt.

### 🛠️ Tools & MCP (Model Context Protocol)
- **Built-in Tools**: `agent_tools` (create/update/ask agents), `web_search`, `memory` (save_memory), `sandbox` (windowed `read_file`, targeted `edit_file`, `grep`, `glob`, `shell`, `run_python`, server management), `media`, and `colony_tools`.
- **MCP Integration**: Powered by the official `@modelcontextprotocol/sdk` supporting stdio and Streamable HTTP (with SSE fallback), cursor pagination, live tool refresh, and isolated child-process environments.
- Every tool execution is enforced against the agent's explicit tool allowlist.

### 🎙️ Media Generation
- Generate local images and speech through Hive's host-side `media` tool group.
- `generate_image` uses the configured local FLUX/Ollama image model and saves PNG artifacts.
- `generate_speech` uses the configured local Orpheus/Ollama TTS model, decodes with SNAC, and saves WAV artifacts.
- Media backends run outside the sandbox. Agents should call `generate_image` or `generate_speech` directly, not install Orpheus, SNAC, FLUX, torch, npm packages, or model files inside sandbox containers.

### 🧠 Models & Providers
- **Local-First (Ollama)**: Browse, pull, load/unload, and delete local Ollama models with live progress tracking and per-model tool capability detection.
- **Native Frontier Cloud Providers**: First-class direct support via the [Vercel AI SDK](https://ai-sdk.dev) with provider-native capabilities:
  - **Anthropic (`anthropic/…`)**: Ephemeral prompt caching and extended thinking.
  - **OpenAI (`openai/…`)**: Reasoning model support (`gpt-5*`, `o*`, `codex*`) with reasoning effort & summaries.
  - **Google Gemini (`gemini/…`)**: Native `thinkingConfig` and multi-turn thought preservation.

---

## Architecture & Security

### Project Structure
Hive is organized as a monorepo:
- **`client/`**: React 19, Vite, Tailwind CSS, and Zustand frontend.
- **`server/`**: Node.js, Express 5 backend with WebSocket (`ws`), Server-Sent Events, and `better-sqlite3`.
- **`desktop/`**: Electron wrapper for a native application experience.
- **`scripts/`**: Utilities for harness evaluation (`eval-harness.js`), detached launching, and database recovery.

### Security Model
- **Local-First Secrets**: `~/.hive` permissions are strictly `0700` and the database `hive.db` is `0600`. Secrets are masked in the UI and can use `env:NAME` references resolved only at runtime.
- **Per-Agent Tool Allowlists**: Every tool call (including MCP tools) is enforced against the agent's configured tool list; MCP stdio child processes inherit a minimal scrubbed environment without host secrets.
- **Sandbox Hardening**: Agent sandboxes run as a non-root user (`hive`) inside Docker containers (Node 22, Python 3, `rg`, `fd`, `jq`) with `--cap-drop=ALL`, `no-new-privileges`, CPU/memory caps, loopback-only port binds (`127.0.0.1`), and **no network access** by default.
- **Authentication**: Gated by `HIVE_AUTH_TOKEN`. A random token is generated on first boot for UI authentication.
- **External automation**: Enabled webhooks require their own secret, retain only allowlisted delivery metadata, and share bounded automation concurrency. Unattended runs do not inherit repo/GitHub write authority.
- **Rate Limiting**: Bounded rate limiters protect mutating API requests and incoming webhook deliveries.

### Environment-Backed Secrets
Instead of storing raw API keys in SQLite, you can store references (like `env:ANTHROPIC_API_KEY`, `env:OPENAI_API_KEY`, or `env:GEMINI_API_KEY`) in Hive and inject the real values from your shell, OS secret store, or deployment environment at launch.

---

## Getting Started

### Prerequisites
- [Node.js](https://nodejs.org) ≥ 22 (current LTS recommended)
- [Ollama](https://ollama.com) running locally (`ollama serve`) with at least one model pulled (e.g., `ollama pull qwen2.5:7b`).
- *(Optional)* [Docker](https://www.docker.com) for isolated non-root agent sandboxes.

### 1. Desktop App (Recommended)
Download the installer from [GitHub Releases](https://github.com/SantiaGoMode/hive/releases) (macOS `.dmg` or Linux `.AppImage`/`.deb`). Windows packaging remains available for local builds but is not published until Authenticode signing is configured. The setup wizard handles model connection and starter agent creation automatically.

Production macOS releases are Developer ID signed and notarized. If Gatekeeper rejects a release artifact, do not bypass quarantine; verify the release checksum and report the rejected version.

### 2. From Source
Clone the repository and install dependencies:
```bash
git clone https://github.com/SantiaGoMode/hive.git
cd hive
npm install
npm install --prefix client
```

#### Running Development Mode (Hot Reload)
```bash
npm run dev
```
Access the dashboard at `http://localhost:5173`.

#### Running Production Mode
```bash
npm run build && npm start
```
Access the dashboard at `http://localhost:3001`.

*On first boot, Hive will check your environment, help you connect models, and generate a `HIVE_AUTH_TOKEN` (saved to `~/.hive/auth_token`) for login.*

Hive creates protected online SQLite backups under `~/.hive/backups` (seven daily backups by default). Check integrity through `/api/system/database/integrity`. To restore, stop Hive and run `npm run db:restore -- <backup-name> --confirm-stopped`; the utility validates the backup and preserves the current database before replacement.

The update, schema-compatibility, rollback, and redacted-support-diagnostics policy is documented in [docs/RELEASE_AND_RECOVERY.md](docs/RELEASE_AND_RECOVERY.md). A support report can be downloaded from Settings → Advanced → Maintenance actions without including prompts, stored rows, paths, URLs, headers, or credential values.

---

## Data & Configuration

All Hive data is stored locally in your home directory under `~/.hive/`:
- `hive.db`: SQLite database for configuration, models, and keys.
- `agents/{id}/`: Contains per-agent `MEMORY.md` and conversation history.
- `shared/SHARED.md`: A shared blackboard accessible by all agents.

Key Environment Variables:
- `PORT`: HTTP port (default 3001).
- `HIVE_AUTH_TOKEN`: Protects your API and UI.
- `HIVE_SANDBOX_NETWORK`: Set to `bridge` to allow sandbox containers internet access (default is `none`).
- `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `GEMINI_API_KEY`: Optional direct cloud provider keys (also configurable via `env:NAME` references in Settings).

Media Settings:
- `media_python`: Optional path to the Python interpreter that has SNAC/Torch installed for local speech decoding. This is stored in Hive settings, not bundled into the desktop app.
- `media_tts_model`: Ollama model tag for local Orpheus TTS.
- `media_image_model`: Ollama model tag for local image generation.

---

## Testing & Evaluation

Hive includes backend tests, frontend tests, and an offline agent-harness evaluation runner:
```bash
npm test               # Run backend tests (uses mock Ollama and in-memory DB)
npm run test:client    # Run frontend tests (Vitest + JSDOM)
npm run eval           # Run deterministic agent-harness evals (allowlists, replay, compaction, coding tools, loop breakers)
npm run eval -- --replay-db   # Audit saved SQLite chat transcripts for anomalies
npm run test:ci        # Run all tests, linting, and production build
```

---

## License

ISC License. See the `package.json` for more details.
