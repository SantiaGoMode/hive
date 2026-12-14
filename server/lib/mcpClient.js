/**
 * MCP (Model Context Protocol) client manager — powered by @modelcontextprotocol/sdk.
 *
 * Supports:
 *   stdio  — local child processes via StdioClientTransport (with allowlisted env)
 *   http   — Streamable HTTP (2025-03-26+) with automatic legacy HTTP+SSE fallback
 *
 * Tool naming: {serverId}__{toolName}
 */

const fs = require('fs');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { SSEClientTransport } = require('@modelcontextprotocol/sdk/client/sse.js');
const { ToolListChangedNotificationSchema } = require('@modelcontextprotocol/sdk/types.js');
const db = require('../db');
const { parseEnvRef, resolveSecret } = require('./secrets');
const { logSwallowed } = require('./logSwallowed');
const { truncateToolResult } = require('./contextManager');

const MCP_TIMEOUT_MS       = 45_000;
const MCP_RESULT_MAX_LEN   = 12_000;
const MCP_STDERR_MAX_LEN   = 16_384;
const MCP_RECONNECT_DELAYS = [2_000, 5_000, 15_000];
const MCP_CLIENT_INFO      = { name: 'hive', version: require('../../package.json').version || '1.0.0' };

// Baseline non-secret runtime environment passed to stdio MCP children.
// Never pass raw host `process.env`, which leaks HIVE_AUTH_TOKEN, cloud API
// keys, GITHUB_TOKEN, and AWS credentials into third-party MCP processes.
const SAFE_BASE_ENV_KEYS = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TEMP', 'TMP',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'NODE_ENV',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME',
  'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'SYSTEMROOT', 'COMSPEC',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
];

function resolveEnv(env = {}) {
  const out = {};
  for (const [key, value] of Object.entries(env || {})) {
    out[key] = resolveSecret(value);
  }
  return out;
}

function buildSafeMcpEnv(env = {}, hostEnv = process.env) {
  const base = {};
  for (const key of SAFE_BASE_ENV_KEYS) {
    if (hostEnv && hostEnv[key] != null) base[key] = hostEnv[key];
  }
  return { ...base, ...resolveEnv(env) };
}

function maskEnvForStatus(env = {}, secretKeys = []) {
  const secrets = new Set(secretKeys || []);
  const out = {};
  for (const [key, value] of Object.entries(env || {})) {
    out[key] = secrets.has(key) && value && !parseEnvRef(value) ? '••••••••' : value;
  }
  return out;
}

// Resolve optional HTTP headers for remote MCP servers from env map
// (e.g. Authorization, X-API-Key, or custom header entries).
function buildHttpHeaders(env = {}) {
  const resolved = resolveEnv(env);
  const headers = {};
  for (const [key, val] of Object.entries(resolved)) {
    if (!val) continue;
    headers[key] = String(val);
  }
  return Object.keys(headers).length ? headers : undefined;
}

// Servers that scope access to directories (e.g. server-filesystem) resolve
// RELATIVE paths against their own process cwd. Spawning with cwd set to the
// first directory argument makes relative paths resolve inside the sandbox root.
function inferCwdFromArgs(args) {
  for (const a of Array.isArray(args) ? args : []) {
    try {
      if (typeof a === 'string' && a.startsWith('/') && fs.statSync(a).isDirectory()) return a;
    } catch { /* not an existing dir — keep looking */ }
  }
  return undefined;
}

// ── Content extraction ─────────────────────────────────────────────────────────
function extractContent(result) {
  const isError = result?.isError === true;
  const content = result?.content;

  let text;
  if (!content) {
    text = JSON.stringify(result);
  } else if (!Array.isArray(content)) {
    text = String(content);
  } else {
    text = content.map(c => {
      if (c.type === 'text') return c.text;
      if (c.type === 'image') return `[image: ${c.mimeType || 'unknown'}]`;
      if (c.type === 'audio') return `[audio: ${c.mimeType || 'unknown'}]`;
      if (c.type === 'resource' && c.resource?.text) return c.resource.text;
      return JSON.stringify(c);
    }).join('\n');
  }

  if (isError) text = `[MCP ERROR] ${text}`;
  return truncateToolResult(text, MCP_RESULT_MAX_LEN);
}

// ── SDK-backed Connection Wrapper ─────────────────────────────────────────────
class SdkMcpConnection {
  constructor(serverConfig, { onToolsChanged = null, onUnexpectedClose = null } = {}) {
    this.config = serverConfig;
    this.onToolsChanged = onToolsChanged;
    this.onUnexpectedClose = onUnexpectedClose;
    this.client = null;
    this.transport = null;
    this.connected = false;
    this._closing = false;
    this._stderr = '';
  }

  _stderrSnippet() {
    const clean = this._stderr.trim();
    if (!clean) return '';
    return clean.split('\n').slice(-4).join(' | ').slice(0, 300);
  }

  async _connectWithTransport(transport) {
    const client = new Client(MCP_CLIENT_INFO, { capabilities: {} });
    client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      try { await this.onToolsChanged?.(); }
      catch (e) { logSwallowed('mcpClient:toolsChanged', e, { server: this.config.name }); }
    });

    if (transport.stderr) {
      transport.stderr.on('data', d => {
        this._stderr += d.toString();
        if (this._stderr.length > MCP_STDERR_MAX_LEN) {
          this._stderr = this._stderr.slice(-MCP_STDERR_MAX_LEN);
        }
      });
    }

    transport.onclose = () => {
      const wasConnected = this.connected;
      this.connected = false;
      if (wasConnected && !this._closing) {
        this.onUnexpectedClose?.();
      }
    };

    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`MCP connect timed out after ${MCP_TIMEOUT_MS / 1000}s`)), MCP_TIMEOUT_MS),
    );
    await Promise.race([client.connect(transport), timeout]);
    this.client = client;
    this.transport = transport;
    this.connected = true;
  }

  async connect() {
    this._closing = false;
    this._stderr = '';
    const args = Array.isArray(this.config.args)
      ? this.config.args
      : JSON.parse(this.config.args || '[]');
    const env = this.config.env && typeof this.config.env === 'object'
      ? this.config.env
      : JSON.parse(this.config.env || '{}');

    if (this.config.transport === 'http') {
      const url = new URL(this.config.url);
      const headers = buildHttpHeaders(env);
      const opts = headers ? { requestInit: { headers } } : undefined;
      try {
        await this._connectWithTransport(new StreamableHTTPClientTransport(url, opts));
        return;
      } catch (streamableErr) {
        // Fallback for legacy HTTP+SSE (2024-11-05) MCP servers
        try {
          await this._connectWithTransport(new SSEClientTransport(url, opts));
          return;
        } catch {
          throw streamableErr;
        }
      }
    }

    const transport = new StdioClientTransport({
      command: this.config.command,
      args,
      env: buildSafeMcpEnv(env),
      cwd: inferCwdFromArgs(args),
      stderr: 'pipe',
    });
    try {
      await this._connectWithTransport(transport);
    } catch (err) {
      const detail = this._stderrSnippet();
      throw new Error(detail ? `${err.message} — ${detail}` : err.message);
    }
  }

  // Paginated tools/list supporting nextCursor
  async listTools() {
    if (!this.client) return [];
    const all = [];
    let cursor;
    for (let page = 0; page < 50; page++) {
      const res = await this.client.listTools(cursor ? { cursor } : undefined, { timeout: MCP_TIMEOUT_MS });
      if (Array.isArray(res?.tools)) all.push(...res.tools);
      cursor = res?.nextCursor;
      if (!cursor) break;
    }
    return all;
  }

  async callTool(name, args) {
    if (!this.client) throw new Error('MCP client is not connected');
    const result = await this.client.callTool(
      { name, arguments: args || {} },
      undefined,
      { timeout: MCP_TIMEOUT_MS },
    );
    return extractContent(result);
  }

  disconnect() {
    this._closing = true;
    this.connected = false;
    try { Promise.resolve(this.client?.close?.()).catch(() => {}); } catch {}
    try { Promise.resolve(this.transport?.close?.()).catch(() => {}); } catch {}
    this.client = null;
    this.transport = null;
  }
}

// ── MCP Manager ────────────────────────────────────────────────────────────────

class McpManager {
  constructor() {
    this.clients       = new Map(); // serverId → { connection, server, tools }
    this.toolIndex     = new Map(); // 'serverId__toolName' → serverId
    this.lastErrors    = new Map(); // serverId → error string
    this._reconnecting = new Set();
  }

  _clearServerTools(serverId) {
    for (const key of [...this.toolIndex.keys()]) {
      if (key.startsWith(`${serverId}__`)) this.toolIndex.delete(key);
    }
  }

  _indexServerTools(serverId, tools) {
    this._clearServerTools(serverId);
    for (const tool of tools) {
      this.toolIndex.set(`${serverId}__${tool.name}`, serverId);
    }
  }

  async loadAll() {
    const servers = db.prepare('SELECT * FROM mcp_servers WHERE enabled = 1').all();
    for (const server of servers) {
      try {
        await this._connect(server);
      } catch (e) {
        this.lastErrors.set(server.id, e.message);
        console.warn(`[mcp] Failed to connect "${server.name}": ${e.message}`);
      }
    }
  }

  async _connect(server) {
    const conn = new SdkMcpConnection(server, {
      onToolsChanged: async () => {
        const entry = this.clients.get(server.id);
        if (!entry || entry.connection !== conn) return;
        const freshTools = await conn.listTools();
        entry.tools = freshTools;
        this._indexServerTools(server.id, freshTools);
      },
      onUnexpectedClose: () => {
        if (this.clients.get(server.id)?.connection === conn) {
          console.warn(`[mcp] "${server.name}" disconnected unexpectedly — scheduling reconnect`);
          this.clients.delete(server.id);
          this.lastErrors.set(server.id, 'Connection closed unexpectedly — reconnecting…');
          this._autoReconnect(server.id, 0);
        }
      },
    });

    await conn.connect();
    const tools = await conn.listTools();

    this._indexServerTools(server.id, tools);
    this.clients.set(server.id, { connection: conn, server, tools });
    this.lastErrors.delete(server.id);
    this._reconnecting.delete(server.id);
    console.log(`[mcp] Connected "${server.name}" (${tools.length} tool${tools.length !== 1 ? 's' : ''})`);
    return tools;
  }

  _autoReconnect(serverId, attempt) {
    if (attempt >= MCP_RECONNECT_DELAYS.length) {
      console.warn(`[mcp] "${serverId}" — gave up after ${MCP_RECONNECT_DELAYS.length} reconnect attempts`);
      this.lastErrors.set(serverId, `Auto-reconnect failed after ${MCP_RECONNECT_DELAYS.length} attempts`);
      this._reconnecting.delete(serverId);
      this._clearServerTools(serverId);
      return;
    }
    this._reconnecting.add(serverId);
    const delay = MCP_RECONNECT_DELAYS[attempt];
    const timer = setTimeout(async () => {
      const server = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(serverId);
      if (!server || !server.enabled) {
        this._reconnecting.delete(serverId);
        this._clearServerTools(serverId);
        return;
      }
      console.log(`[mcp] Reconnecting "${server.name}" (attempt ${attempt + 1}/${MCP_RECONNECT_DELAYS.length})…`);
      try {
        await this._connect(server);
        console.log(`[mcp] Reconnected "${server.name}" successfully`);
      } catch (e) {
        this.lastErrors.set(serverId, e.message);
        this._autoReconnect(serverId, attempt + 1);
      }
    }, delay);
    timer.unref?.();
  }

  async reconnect(serverId) {
    this.disconnect(serverId);
    const server = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(serverId);
    if (!server || !server.enabled) return;
    try {
      await this._connect(server);
    } catch (e) {
      this.lastErrors.set(serverId, e.message);
      throw e;
    }
  }

  disconnect(serverId) {
    this._reconnecting.delete(serverId);
    const entry = this.clients.get(serverId);
    if (entry) {
      entry.connection.disconnect();
      this.clients.delete(serverId);
    }
    this._clearServerTools(serverId);
  }

  async test(serverConfig) {
    const conn = new SdkMcpConnection(serverConfig);
    try {
      await conn.connect();
      const tools = await conn.listTools();
      conn.disconnect();
      return { success: true, tool_count: tools.length, tools: tools.map(t => t.name) };
    } catch (err) {
      try { conn.disconnect(); } catch {}
      throw err;
    }
  }

  getToolDefinitions(serverIds = []) {
    const defs = [];
    for (const serverId of serverIds) {
      const entry = this.clients.get(serverId);
      if (!entry) continue;
      for (const tool of entry.tools) {
        defs.push({
          type: 'function',
          function: {
            name:        `${serverId}__${tool.name}`,
            description: `[${entry.server.name}] ${tool.description || ''}`.trim(),
            parameters:  tool.inputSchema || { type: 'object', properties: {} },
          },
        });
      }
    }
    return defs;
  }

  isMcpTool(toolName) {
    return this.toolIndex.has(toolName);
  }

  async callTool(namespacedName, args) {
    const serverId = this.toolIndex.get(namespacedName);
    if (!serverId) throw new Error(`Unknown MCP tool: ${namespacedName}`);

    let entry = this.clients.get(serverId);
    if (!entry) {
      if (this._reconnecting.has(serverId)) {
        throw new Error('MCP server is reconnecting — try again in a moment');
      }
      const server = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(serverId);
      if (!server?.enabled) throw new Error(`MCP server not connected: ${serverId}`);
      console.log(`[mcp] "${server.name}" disconnected at call time — attempting reconnect`);
      try {
        await this._connect(server);
        entry = this.clients.get(serverId);
      } catch (e) {
        throw new Error(`MCP server reconnect failed: ${e.message}`);
      }
    }

    const actualName = namespacedName.slice(serverId.length + 2);
    return entry.connection.callTool(actualName, args);
  }

  getServerName(namespacedName) {
    const serverId = this.toolIndex.get(namespacedName);
    if (!serverId) return null;
    return this.clients.get(serverId)?.server?.name ?? null;
  }

  getStatus() {
    const servers = db.prepare('SELECT * FROM mcp_servers ORDER BY created_at DESC').all();
    return servers.map(s => {
      const client = this.clients.get(s.id);
      const env = JSON.parse(s.env || '{}');
      const secretKeys = JSON.parse(s.env_secret_keys || '[]');
      return {
        ...s,
        args:            JSON.parse(s.args || '[]'),
        env:             maskEnvForStatus(env, secretKeys),
        env_secret_keys: secretKeys,
        connected:       !!client,
        tool_count:      client?.tools?.length ?? 0,
        tool_names:      client?.tools?.map(t => t.name) ?? [],
        last_error:      this.lastErrors.get(s.id) ?? null,
      };
    });
  }
}

const manager = new McpManager();
manager._test = { resolveEnv, maskEnvForStatus, buildSafeMcpEnv, buildHttpHeaders, extractContent };

module.exports = manager;
