---
layout: guide
title: Frequently asked questions
description: Quick answers about privacy, coworkers, Rooms, live thinking, models, MCP tools, platforms, and recovery.
permalink: /docs/faq/
section: Help
previous_url: /docs/troubleshooting/
previous_label: Troubleshooting
---

## Can Hive run without a cloud account?

Yes. Run Ollama locally and choose local models. Frontier cloud providers (Anthropic, OpenAI, Gemini) are completely optional and require no LiteLLM or proxy layer.

## Where does Hive store data?

Under `~/.hive` by default, or the directory set by `HIVE_HOME`. The SQLite database defaults to `~/.hive/hive.db` (`0600`).

## How do Coworkers and Rooms work together?

Every **Coworker** has a persistent Workday-style **Profile** (role, personality, model, tools, `MEMORY.md`, and live scorecard) plus 1-on-1 DM threads. **Rooms** (`#engineering`, `#research`) let you bring multiple coworkers into one shared group chat with `@mention` autocomplete, file & image attachments, and loop-safe organic coworker handoffs.

## Can different coworkers use different models?

Yes. Each coworker has their own assigned model — you can mix a local Ollama model (e.g. `gemma4` or `qwen3:8b`) for one coworker with `anthropic/claude-sonnet-4-6` or `openai/gpt-5` for another, even inside the same Room.

## How do I see what a reasoning model is thinking?

Click the **Thinking** pill in any Chat or Room composer (automatically enabled for reasoning-capable models). Hive streams live reasoning tokens, elapsed time, and active tool calls in a collapsible drawer while you wait.

## Does Hive support OpenAI, Anthropic, and Gemini?

Yes, natively using your own API keys in **Settings → Models & Providers** (with Anthropic prompt caching/extended thinking, OpenAI reasoning models, and Gemini `thinkingConfig`). Hive also runs completely offline with Ollama.

## Does Hive support MCP?

Yes. Connect stdio or Streamable HTTP MCP servers in **Skills & MCP** and enable them per coworker in their Profile settings.

## Do sandboxed agents have internet access?

Not by default. Docker sandbox networking defaults to `none`. Set `HIVE_SANDBOX_NETWORK=bridge` only when required and after reviewing the security implications.

## Can I access Hive remotely?

Hive binds to `127.0.0.1` by default. Remote exposure is possible but requires deliberate network configuration, TLS, strict origins, authentication, and a trusted reverse proxy. A tunnel does not replace those controls.

## Are Windows installers available?

Not currently. macOS and Linux artifacts are published. Windows packaging can be built locally but public installers wait on signing.

## How are secrets stored?

Hive stores masked provider settings in a `0600` SQLite database (`~/.hive/hive.db`) or resolves `env:NAME` references purely in memory at runtime.

## How do I back up Hive?

Hive creates protected online SQLite backups under `~/.hive/backups` every 24 hours and retains seven by default. See [Backups and recovery]({{ '/docs/backups-and-recovery/' | relative_url }}).

## How do I report a problem without leaking private data?

Download the redacted report from **Settings → General → System & Maintenance → Maintenance actions**. It omits prompts, stored rows, paths, URLs, headers, and credentials.
