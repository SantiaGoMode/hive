---
layout: guide
title: Rooms (Group Chats)
description: Bring multiple coworkers into a shared channel with @mention autocomplete, file & image attachments, live thinking, and organic handoffs.
nav_order: 3
section: Capabilities
permalink: /docs/rooms/
previous_url: /docs/agents-and-tools/
previous_label: Coworkers & tools
next_url: /docs/skills-and-mcp/
next_label: Skills & MCP
---

**Rooms** bring your coworkers together into one shared conversation — like Slack or Discord channels for your AI staff, running directly inside the main Workspace sidebar.

![Hive Room group chat with @mention autocomplete]({{ '/screenshots/v21-room.png' | relative_url }})

---

## Create a Room

1. Click **`+`** next to **Rooms** in the left Workspace sidebar (or **New room** in Home's command bar).
2. Name the room (for example `engineering`, `research`, or `product-launch`) and add an optional topic.
3. Select the coworkers you want in the room and click **Create Room**.

Rooms appear permanently under **ROOMS** in the sidebar and in Home's `"What are we working on?"` quick-launch pills.

---

## Address Everyone or `@mention` Specialists

- **Broadcast to the room:** Send a message with **All** selected and each coworker in the room replies in turn, seeing what teammates before them already wrote (`[Iris Morgan (Research Analyst)]: ...`) so they build on each other instead of repeating.
- **Target specific coworkers:** Type **`@`** in the composer to open the inline autocomplete popover (`↑` / `↓` / `Enter` / `Tab`), or click quick `@Name` target pills above the input.
- **Organic coworker handoffs:** When you mention one coworker (for example `@Iris`) and they conclude by tagging another teammate in the room (`@Sam please patch this`), Hive automatically queues that teammate next with a **Tagged by Iris Morgan** indicator. Handoffs are strictly capped (max 2 hops, never re-invoking the same speaker in one turn) so loops cannot occur.

---

## File & Image Attachments

Drag and drop files directly onto a Room or click the **paperclip** icon in the floating composer:

- **Images** (PNG, JPEG, WebP, etc., up to 10 MB) are sent as multimodal image parts to every coworker replying in that turn.
- **Text, code, Markdown, JSON, and CSV files** are injected cleanly into the turn context while SQLite stores concise filename tags (`[spec.md]`) rather than raw binary blobs.

---

## Live Thinking, Tools & Inspector

- Every coworker in a Room runs through Hive's full agent loop using their own model, memory (`MEMORY.md`), skills, and tool allowlist (including sandbox coding tools and MCP servers).
- Toggle **Thinking** in the composer to stream each speaker's live reasoning with an elapsed timer, active tool cards, and an `"Up next"` indicator. Press **`Esc`** at any time to stop the current turn and cancel remaining queued speakers.
- Open the **Right Inspector** (`⌘I`) to view **Members** (with live working status and 1-click DM links) or check **Missions** for background autonomous runs.
