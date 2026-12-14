---
layout: guide
title: Security and architecture
description: Understand Hive's local-first security model, sandbox boundaries, and secrets controls.
nav_order: 5
section: Capabilities
permalink: /docs/security-and-architecture/
previous_url: /docs/discord-bridge/
previous_label: Discord bridge
next_url: /docs/guides/first-agent/
next_label: Create your first agent
---

Hive is designed with a strict "local-first" security model, but because it executes arbitrary AI-generated code (via Sandboxes and Colonies), multiple layers of hardening are applied.

---

## 1. Secrets Management

### The Default Model
- Keys (Anthropic, OpenAI, etc.) are saved in `~/.hive/hive.db` (mode `0600`).
- The UI masks these values. The Express API *never* returns cleartext keys to the client.

### The Zero-Rest Model (Environment-Backed Secrets)
If storing API keys in SQLite is unacceptable for your threat model:
1. Clear the keys from the UI.
2. Enter references like `env:MY_COMPANY_OPENAI_KEY` in the settings fields.
3. Launch Hive from an environment populated by your shell, OS secret store, or deployment secret manager.
4. `server/lib/secrets.js` resolves the `env:` prefix, meaning the keys exist only in memory, never on disk.

---

## 2. API Hardening

The Hive backend (`server/`) is protected against unauthorized access.

- **Authentication**: Gated by `HIVE_AUTH_TOKEN`. Mutating requests (POST, PUT, DELETE) and WebSocket upgrades are rejected without it.
- **CORS**: Restricted to `localhost` and whatever is specified in `HIVE_ALLOWED_ORIGINS`.
- **Rate Limiting**: Built-in bounding (default 60 requests per minute) on mutating routes to prevent brute-force attacks or runaway scripts.

---

## 3. Sandbox Hardening

Agents running code in the `sandbox` are highly restricted.
See `server/lib/sandbox.js`.

- **Non-Root User**: Containers run as an unprivileged `hive` user (`Node 22`, `Python 3`, `rg`, `fd`, `jq`).
- **Network**: `network=none` by default. Agents cannot exfiltrate data or download malicious packages unless explicitly granted `HIVE_SANDBOX_NETWORK=bridge`.
- **Capabilities & Ports**: Containers run with `--cap-drop=ALL`, `no-new-privileges`, and loopback-only port bindings (`127.0.0.1`).
- **Resource Limits**: Memory (`--memory=1g --memory-swap=1g`) and CPU caps prevent fork-bombs or memory leaks from crashing the host machine.
- **Path & Mount Confinement**: The sandbox is mounted strictly to `/workspace`. Read-only mounts reject both tool-level edits and REST file writes; writable Colony runs execute inside isolated `git worktree` checkouts.

---

## 4. Harness Isolation & Evaluation

Hive routes both interactive chat and headless Colony/Pipeline/Schedule execution through a single unified execution engine (`server/lib/agentLoop.js`):

1. **Tool Allowlists**: Every tool call (built-in and MCP) is checked against the agent's explicit allowlist before execution.
2. **MCP Environment Scrubbing**: Stdio MCP servers launch with a minimal allowlisted environment (`buildSafeMcpEnv`) so host API keys and Hive tokens are never exposed to external MCP processes.
3. **Context Compaction & Lossless Transcripts**: Long sessions stay within budget using two-stage compaction while persisting full reasoning and tool transcripts in SQLite (`chat_sessions` / `chat_messages`).
4. **Offline Harness Evals**: Run `npm run eval` to verify tool enforcement, transcript replay, compaction, coding tools, and loop breakers, or `npm run eval -- --replay-db` to audit real chat sessions.
