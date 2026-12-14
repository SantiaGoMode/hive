---
layout: guide
title: Models and providers
description: Configure local Ollama models alongside native Anthropic, OpenAI, and Google Gemini providers.
permalink: /docs/models-and-providers/
section: Start here
previous_url: /docs/getting-started/
previous_label: Getting started
next_url: /docs/configuration/
next_label: Configuration
---

Hive runs fully offline with Ollama and supports frontier cloud providers (Anthropic, OpenAI, Google Gemini) natively — no proxy or gateway required. Each agent and Staff profile can prefer a different model.

## Local models with Ollama

1. Install [Ollama](https://ollama.com).
2. Start it with `ollama serve`.
3. In Hive, open **Models → Local**.
4. Pull a model, wait for the progress indicator, and run the connection check.
5. Select the model when creating an agent or editing a Staff profile.

The default Ollama endpoint is `http://127.0.0.1:11434`. An unprefixed model ID is treated as an Ollama model. The setup check only requires a reachable Ollama service; you can pull a model afterward.

## Native cloud providers

Configure provider keys in **Settings → Cloud Providers** (or pass them via environment variables at launch):

| Provider | Environment variable | Model prefix | Native v2 features |
|---|---|---|---|
| Anthropic | `ANTHROPIC_API_KEY` | `anthropic/` | Ephemeral prompt caching, extended thinking |
| OpenAI | `OPENAI_API_KEY` | `openai/` | Reasoning models (`gpt-5*`, `o*`, `codex*`) with reasoning effort & summaries |
| Google Gemini | `GEMINI_API_KEY` | `gemini/` | `thinkingConfig` & multi-turn thought preservation |

Environment values take precedence over database values. Hive masks stored credentials in the UI and logs. Use an `env:VARIABLE_NAME` reference when you want configuration to name a secret without storing its value in SQLite.

## Choosing models

- Use a small local model for classification, formatting, and frequent scheduled work.
- Use a strong reasoning or coding model for Colony roles that make consequential decisions.
- Set a Staff model preference for the normal default; a Colony launch model plan can override it for that run.
- Test tool calling before assigning a model to an agent that depends on MCP or sandbox tools.

If a provider fails, see [Troubleshooting]({{ '/docs/troubleshooting/' | relative_url }}).
