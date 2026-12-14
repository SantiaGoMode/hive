---
layout: guide
title: Agents and tools
description: Create specialized agents, assign capabilities, and run code safely inside hardened sandboxes.
nav_order: 2
section: Capabilities
permalink: /docs/agents-and-tools/
previous_url: /docs/staff/
previous_label: Staff
next_url: /docs/colony-missions/
next_label: Colony missions
---

This chapter details how Agents function internally, the specifics of the Docker Sandbox, and the exact constraints of the built-in toolset.

---

## 1. Agent Anatomy

An Agent in Hive is defined by a portable JSON structure (often saved as `.agent.json` on export).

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
1. Go to **Settings → MCP Servers**.
2. Define the transport (`stdio` or `http`).
3. **Command/Args**: e.g., `npx`, `-y`, `@modelcontextprotocol/server-filesystem`, `/path/to/expose`.
4. **Environment Variables**: Pass `env:MY_SECRET` to safely resolve secrets at runtime. Stdio child processes receive a minimal scrubbed environment so unrelated host secrets are never leaked to MCP servers.

Once configured, toggle the MCP server on for a specific agent in the Agent editing UI. The agent will immediately gain access to all tools exposed by that server.
