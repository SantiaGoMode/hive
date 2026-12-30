---
layout: guide
title: Hive documentation
description: Install Hive, connect local Ollama or frontier cloud models, hire AI coworkers, collaborate in Rooms, and automate work safely on your machine.
permalink: /docs/
section: Start here
next_url: /docs/installation/
next_label: Installation
---

Hive is a local-first AI coworker workspace built around **four focused surfaces**:

1. **Home** — Prompt-first command bar, **Rooms** (group chats), and **Coworkers** (1-on-1 DMs + Workday-style profiles & live scorecards).
2. **Automations** — Recurring **Schedules** and secret-verified **Webhooks** that run coworkers unattended.
3. **Skills & MCP** — Connect external **MCP servers** (GitHub, Postgres, Slack, etc.), author reusable **Skills**, and inspect built-in tools.
4. **Settings** — **General** (appearance & system monitor), **Models & Providers** (local Ollama + native Anthropic, OpenAI, and Gemini keys), and **Integrations** (Discord & Ngrok).

New to Hive? Follow [Your first hour with Hive]({{ '/docs/guides/first-hour/' | relative_url }}) for an end-to-end tour.

## Choose a starting point

| I want to… | Start here |
|---|---|
| Install the signed desktop app or run from source | [Installation]({{ '/docs/installation/' | relative_url }}) |
| Connect Ollama or Anthropic / OpenAI / Gemini | [Models and providers]({{ '/docs/models-and-providers/' | relative_url }}) |
| Hire a coworker or inspect their Workday profile | [Coworkers & tools]({{ '/docs/agents-and-tools/' | relative_url }}) |
| Collaborate with multiple coworkers in one channel | [Rooms (group chats)]({{ '/docs/rooms/' | relative_url }}) |
| Stream live thinking, attachments, and lossless history | [Chat, live thinking & sessions]({{ '/docs/guides/chat-sessions/' | relative_url }}) |
| Connect GitHub, filesystem, or database tools via MCP | [Skills & MCP]({{ '/docs/skills-and-mcp/' | relative_url }}) |
| Schedule recurring coworker tasks or incoming webhooks | [Schedules]({{ '/docs/guides/schedules/' | relative_url }}) or [Webhooks]({{ '/docs/guides/webhooks/' | relative_url }}) |
| Understand sandboxes, secrets, and backups | [Security & architecture]({{ '/docs/security-and-architecture/' | relative_url }}) |
| Fix a problem | [Troubleshooting]({{ '/docs/troubleshooting/' | relative_url }}) |

## Capability map

### Coworkers & collaboration

- **[Coworkers & tools]({{ '/docs/agents-and-tools/' | relative_url }})** — Workday-style AI coworkers with roles, personalities, live performance scorecards, editable `MEMORY.md`, and hardened Docker sandboxes.
- **[Rooms (group chats)]({{ '/docs/rooms/' | relative_url }})** — Shared channels (`#engineering`, `#research`) with `@mention` autocomplete, file & image attachments, live per-coworker thinking, and loop-safe organic handoffs.
- **[Chat, live thinking & sessions]({{ '/docs/guides/chat-sessions/' | relative_url }})** — Editorial chat, live reasoning stream, Right Inspector (Threads, Memory, Workspace), and automatic two-stage context compaction.

### Models, tools & automation

- **[Models and providers]({{ '/docs/models-and-providers/' | relative_url }})** — Local-first Ollama plus native Anthropic, OpenAI, and Google Gemini via the Vercel AI SDK.
- **[Skills & MCP]({{ '/docs/skills-and-mcp/' | relative_url }})** — Official `@modelcontextprotocol/sdk` (stdio + Streamable HTTP), reusable skill playbooks, and explicit per-coworker tool allowlists.
- **[Automations & webhooks]({{ '/docs/integrations-and-webhooks/' | relative_url }})** — Cron schedules, secret-verified inbound webhooks, tunnels, and bounded concurrency.
- **[Discord bridge]({{ '/docs/discord-bridge/' | relative_url }})** — Chat with coworkers and receive alerts in your private Discord server.

## Operating Hive

Hive stores its state locally under `~/.hive` (`0700`) in SQLite (`hive.db`, `0600`). Read [Security and architecture]({{ '/docs/security-and-architecture/' | relative_url }}) before enabling sandbox network access or remote exposure, and see [Backups and recovery]({{ '/docs/backups-and-recovery/' | relative_url }}) for automatic daily SQLite backups and safe restore commands.
