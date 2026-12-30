---
layout: guide
title: Coworkers and tools
description: Hire Workday-style AI coworkers with live scorecards, assign capabilities, and run code safely inside hardened sandboxes.
nav_order: 2
section: Capabilities
permalink: /docs/agents-and-tools/
previous_url: /docs/getting-started/
previous_label: Getting started
next_url: /docs/rooms/
next_label: Rooms (group chats)
---

This chapter details how Coworkers work in Hive, their Workday-style Profile & Scorecard view, the Docker Sandbox, and the built-in + MCP toolsets.

![Hive Coworker Profile and Scorecard]({{ '/screenshots/v21-profile.png' | relative_url }})

---

## 1. Coworker Profiles & Hiring

Hire a ready-made coworker from the **Hire** modal (8 curated starter roles: Software Engineer, Code Reviewer, Research Analyst, Product Manager, Editorial Writer, Strategy & Data Analyst, Executive Assistant, QA & Security Engineer) or create a custom coworker from scratch.

Toggle between **Chat** and **Profile** in any coworker's header to view and edit:
- **Identity & Working Style:** Name, role/title, badge color, assigned model, and personality.
- **Performance & Activity Scorecard:** Live counts of conversations, DM + Room replies, tool calls executed, token output, and average tokens/sec (`GET /api/agents/:id/stats`).
- **Capabilities & Rooms:** Active skills, tool groups, rooms they participate in, and scheduled runs.
- **Persistent Memory:** Live-editable `MEMORY.md` carried across conversations.

Each coworker is also portable as `.agent.json` on export:

```json
{
  "name": "Sam Patel",
  "persona_role": "Software Engineer",
  "personality": "Pragmatic, dry humor. Verifies with tests before claiming done.",
  "model": "anthropic/claude-sonnet-4-6",
  "system_prompt": "You are a senior software developer...",
  "skills": ["Code Review", "Debugging Methodology"],
  "tools": ["sandbox", "memory"]
}
```

### Models
Model IDs are prefixed by their provider:
- `anthropic/...` (Native Anthropic — ephemeral prompt caching & extended thinking)
- `openai/...` (Native OpenAI — reasoning support for `gpt-5*`, `o*`, `codex*`)
- `gemini/...` (Native Google Gemini — `thinkingConfig` & thought preservation)
- Unprefixed names (e.g., `qwen3:8b`, `llama3.1:8b`) are local Ollama models.

---

## 2. The Docker Sandbox

When an agent needs to execute code (via `shell` or `run_python`), Hive spins up an ephemeral Docker container. 

> [!WARNING]
> By default, `HIVE_SANDBOX_NETWORK=none`. This means `npm install`, `pip install`, and `curl` will hang or fail because the container has no internet access. To enable network access for package installations, set `HIVE_SANDBOX_NETWORK=bridge`.

**Sandbox Specs:**
- **Working Directory:** `/workspace` (Mounted to the agent's workspace or target repository/worktree).
- **Installed Runtimes & CLI:** Node.js 22, Python 3, `ripgrep` (`rg`), `fd`, and `jq`.
- **Security:** Containers run as non-root (`USER hive`) with `--cap-drop=ALL`, `no-new-privileges`, memory/swap caps (`1 GB`), loopback-only port bindings (`127.0.0.1`), and `network=none` by default.

---

## 3. Core Tool Groups

Hive groups tools together and enforces every agent's explicit tool allowlist at execution time.

### `sandbox` Tools
Used for coding, searching, testing, and targeted file edits.

- **`read_file(path, start_line, end_line)`**: Windowed, line-numbered file reader (supports large files without truncating after the first chunk).
- **`edit_file(path, old_string, new_string, replace_all)`**: Targeted search-and-replace editing with uniqueness verification, atomic writes, and unified diff output.
- **`grep(pattern, path, glob)`**: Fast code search across `/workspace` (skips `.git` and `node_modules`).
- **`glob(pattern, path)`**: File discovery including dotfiles (e.g., `.github/workflows/*.yml`).
- **`write_file(path, content)`**: Writes or creates files in `/workspace`.
- **`shell(command, timeout_seconds)`**: Executes bash commands with head+tail output truncation so both start and failure lines are preserved. Default timeout is 60s, max is 600s.
  - *Note:* Interactive commands are prohibited and `npm audit fix --force` is hard-blocked to prevent dependency tree corruption.
- **`run_python(code, filename)`**: Executes Python code inside the container.
- **`start_server(command, port)`**: Boots long-running dev servers in the background with loopback-only port mapping (`127.0.0.1`).

### `memory` Tools
- **`save_memory(fact)`**: Appends a specific string to the agent's `MEMORY.md` file in `~/.hive/agents/{id}/MEMORY.md`. The contents of this file are automatically injected into the agent's system prompt at the start of every session.

### `web_search` Tools
- **`web_search(query)`**: Requires an Ollama sign-in. Returns search results.
- **`web_fetch(url)`**: Scrapes the text content of a given URL.

---

## 4. MCP (Model Context Protocol)

Hive integrates the official `@modelcontextprotocol/sdk` to attach external tool servers to your agents over **stdio** or **Streamable HTTP** (with SSE fallback), including cursor pagination and live `tools/list_changed` refresh.

### Adding an MCP Server
1. Go to **Skills & MCP** (opens on the **MCP Servers** tab by default).
2. Define the transport (`stdio` or `http`), or pick a built-in preset (GitHub, Filesystem, Postgres, Slack, etc.).
3. **Command/Args**: e.g., `npx`, `-y`, `@modelcontextprotocol/server-filesystem`, `/path/to/expose`.
4. **Environment Variables**: Pass `env:MY_SECRET` to safely resolve secrets at runtime. Stdio child processes receive a minimal scrubbed environment so unrelated host secrets are never leaked to MCP servers.

Once configured, toggle the MCP server on for a coworker in **Profile → Prompt, Tools & Advanced → Tools**. They immediately gain access to every tool exposed by that server.
