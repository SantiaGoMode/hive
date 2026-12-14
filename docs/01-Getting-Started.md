---
layout: guide
title: Getting started
description: Install Hive, connect your models, and understand where your local data lives.
nav_order: 1
section: Start here
permalink: /docs/getting-started/
previous_url: /docs/installation/
previous_label: Installation
next_url: /docs/models-and-providers/
next_label: Models and providers
---

This chapter covers the technical specifics of setting up Hive, where data is stored, and how to configure models and environment variables for local or production use.

---

## 1. Directory Structure and Data Layout

All of Hive's persistent state lives in the `~/.hive/` directory in your user's home folder. By default, these files are secured with strict permissions.

```text
~/.hive/
├── hive.db                # SQLite database (agents, staff, lossless chat transcripts, settings, keys) [chmod 0600]
├── auth_token             # Auto-generated UI login token [chmod 0600]
├── agents/
│   └── {agent_id}/
│       └── MEMORY.md      # Markdown file persisting agent context
└── shared/
    └── SHARED.md          # Blackboard file for Colony cross-agent communication
```

> [!CAUTION]
> If you are running Hive on a shared server, ensure `~/.hive` remains `0700` so other users cannot read your database and extract API keys.

---

## 2. Local Models & Cloud API Keys

Hive is local-first with [Ollama](https://ollama.com) and supports frontier cloud providers (Anthropic, OpenAI, Google Gemini) natively — no proxy or gateway required.

### Method A: Local Database (Default)
In the Hive UI, navigate to **Settings → Cloud Providers** and paste your API keys.
- Keys are saved directly to `~/.hive/hive.db` (`chmod 0600`).
- Keys are masked in the UI and never returned in cleartext by the API.
- **Override:** Process environment variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`) *always* win over DB settings.

### Method B: Environment References (`env:NAME`)
If you prefer not to store raw API keys in SQLite:
1. Store `env:ANTHROPIC_API_KEY` (or any env var name) in Settings instead of the raw key.
2. Inject the real secret from your shell, OS keychain, or deployment secret manager at launch.
3. Hive resolves `env:` references only in memory when making provider calls.

---

## 3. Environment Variables

Hive behavior is heavily driven by process environment variables. These can be set in a `.env` file or passed directly at runtime.

| Variable | Default | Purpose |
|----------|---------|---------|
| `PORT` | `3001` | The HTTP port the Express backend binds to. |
| `HIVE_AUTH_TOKEN` | *Random UUID* | Secures the WebSocket and API routes. If missing on boot, Hive generates one and saves it to `~/.hive/auth_token`. |
| `HIVE_ALLOWED_ORIGINS` | `""` | Comma-separated list of extra CORS origins allowed to hit the API. |
| `HIVE_SANDBOX_NETWORK` | `none` | If set to `bridge`, agent docker containers are given outbound internet access. Otherwise, they are completely offline. |
| `HIVE_MUTATION_RATE_LIMIT` | `60` | Max number of mutating (POST/PUT/DELETE) requests allowed per window. |
| `HIVE_MUTATION_RATE_WINDOW_MS` | `60000` | The window in milliseconds for the rate limit. |
| `HIVE_MAX_TRIGGERED_COLONY_RUNS` | `2` | Number of concurrent Colony runs allowed to be triggered by Webhooks to prevent runaway costs. |
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `GEMINI_API_KEY` | *None* | Optional native cloud provider API keys (take precedence over database settings). |

---

## 4. First Boot & Authentication

When you first launch Hive (either via `npm start` or the Desktop app):
1. It validates your Docker installation (required for sandboxes) and Ollama status.
2. It generates a `HIVE_AUTH_TOKEN`.
3. The UI will present an unlock screen. You must paste the token from `~/.hive/auth_token` into this box.
4. **Client-side:** The Vite React app stores this token in browser local storage and sends it via the `Authorization: Bearer` header for all REST calls and via query parameter `?token=` for WebSockets.
