---
layout: guide
title: Chat, live thinking, and sessions
description: Use the editorial chat canvas, stream live reasoning tokens, inspect Threads/Memory/Workspace side-by-side, and manage long sessions.
permalink: /docs/guides/chat-sessions/
section: Coworker guides
previous_url: /docs/guides/agent-tools-memory/
previous_label: Tools, skills, and memory
next_url: /docs/rooms/
next_label: Rooms (group chats)
---

Chat is the 1-on-1 execution surface for any coworker, paired with a persistent left Workspace sidebar (`Rooms` + `Coworkers` + expandable threads) and a slide-out **Right Inspector** (`⌘I`) with **Threads**, live-editable **Memory**, and **Workspace** (skills, tools, and sandbox file preview).

![Hive Editorial Chat and Right Inspector]({{ '/screenshots/v21-chat.png' | relative_url }})

## Live thinking & reasoning toggle

Instead of staring at loading dots while a reasoning model works, Hive renders a **Live Thinking** drawer:

- **Thinking toggle (`Brain` pill):** Located inside the floating composer; defaults ON automatically for reasoning-capable models (`qwen3`, `deepseek-r1`, `gemma4`, `claude-sonnet-4` / `opus-4`, `gpt-5` / `o*`, `gemini-2.5+`) and can be flipped per turn.
- **Live stream & timer:** Shows real-time thinking tokens (auto-scrolling with `Expand`/`Compact` and collapse controls), active tool execution status (`Running web_search…`), a live elapsed timer, and a context-compaction badge when triggered.
- **Completed disclosure:** Once the answer arrives, reasoning collapses neatly into a `Reasoning · 4.2s` disclosure right above the response.

## Start a focused session

1. Type directly into Home's **"What are we working on?"** command bar (with any coworker or `#room` selected), or click a coworker in the left sidebar.
2. Put the goal, relevant context, constraints, and expected format in the first message.
3. Drag and drop text/code files or images directly onto the chat (or use the paperclip button).
4. Watch live thinking, streamed tool calls, and flat editorial markdown responses.

## Give actionable input

```text
Goal: Turn the attached notes into an implementation plan.
Constraints: Do not modify files. Preserve every acceptance criterion.
Output: Scope, assumptions, numbered steps, tests, and open questions.
```

Follow-up messages should correct or add context, not silently redefine the goal.

## Use tools deliberately

If the agent should search, run code, inspect files, or delegate, say what evidence you expect from that tool. A tool call can fail; read the result rather than assuming the action occurred.

## Start a new session when

- the topic or desired outcome changes;
- you changed the system prompt, model, or core tools and want a clean test;
- conversation history is large or contains obsolete assumptions;
- you are comparing two configurations; or
- the agent keeps anchoring on an earlier mistake.

Starting a new session does not clear agent memory.

## Search history

On **Home**, switch the Coworkers search box to **History** and search conversation content across every coworker. Selecting a result jumps straight into that coworker and thread. Normal search filters by name, role, personality, skills, or model.

## Lossless SQLite transcripts & automatic compaction

Hive persists full chat transcripts — including reasoning blocks, tool calls, tool results, and token stats — transactionally in SQLite (`chat_sessions` / `chat_messages`). When a long conversation approaches the agent's context budget:

- At **65%**, Hive micro-compacts older verbose tool outputs into compact references.
- At **80%**, Hive summarizes earlier turns into a structured continuation summary while preserving recent turns verbatim and keeping the complete uncompacted transcript in SQLite.

You can audit saved sessions for tool-error rates, duplicate loops, or token pressure at any time with `npm run eval -- --replay-db`.

## Control context

Chat calls can include system prompt, assigned skills, agent memory, shared guidance, tool and MCP schemas, tool results, and message history. For smaller models:

- use shorter sessions;
- keep memory curated;
- disable unused tools;
- attach only relevant material;
- summarize decisions before moving to a new session.

## Capture durable learning

At the end of useful work, decide where the lesson belongs:

- only this session: leave it in history;
- future work by this agent: save concise memory;
- every specialist in a role: update Staff;
- repeatable procedure: create or update a skill;
- workflow input/output sequence: build a pipeline.
