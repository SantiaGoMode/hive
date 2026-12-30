// Web tools (web_search & web_fetch) — local-first, zero-credit-required web
// access with strict SSRF protection, optional Tavily/Brave/SearXNG support,
// optional Ollama web proxy when available, and official public JSON fallbacks
// (DuckDuckGo Instant Answer API + Wikipedia Search API).

const dns = require('dns').promises;
const net = require('net');
const { getSetting } = require('../config');
const { resolveSecret } = require('../secrets');

const FETCH_TIMEOUT_MS = 15_000;
const MAX_FETCH_BYTES = 512 * 1024;
const MAX_TEXT_CHARS = 16_000;
const MAX_REDIRECTS = 5;
const USER_AGENT = 'Hive/2.1 (+https://github.com/SantiaGoMode/hive)';

// ── SSRF Protection ───────────────────────────────────────────────────────────

function isBlockedIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true;                          // 0.0.0.0/8 (unspecified)
  if (a === 10) return true;                         // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true;                        // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true;           // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true;  // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true;           // 192.168.0.0/16 (RFC1918)
  if (a === 192 && b === 0 && parts[2] === 2) return true;
  if (a >= 224) return true;                         // multicast / reserved
  return false;
}

function isBlockedIpv6(ip) {
  const lower = String(ip || '').toLowerCase().split('%')[0];
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('::ffff:')) {
    const rest = lower.slice(7);
    if (net.isIP(rest) === 4) return isBlockedIpv4(rest);
    const hexParts = rest.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        return isBlockedIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
      }
    }
    return true;
  }
  const firstHextet = parseInt(lower.split(':')[0] || '0', 16);
  if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 (unique local)
  if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 (link-local)
  if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 (multicast)
  return false;
}

function isBlockedIp(ip) {
  const ver = net.isIP(ip);
  if (ver === 4) return isBlockedIpv4(ip);
  if (ver === 6) return isBlockedIpv6(ip);
  return true;
}

async function assertSafePublicUrl(rawUrl, lookupFn = dns.lookup) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Invalid URL — expected an http:// or https:// URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}" — only http and https are allowed.`);
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error(`Blocked URL host "${host}" (local/private network access is not allowed).`);
  }
  if (net.isIP(host)) {
    if (isBlockedIp(host)) {
      throw new Error(`Blocked IP address "${host}" (private/loopback/metadata ranges are not allowed).`);
    }
    return parsed;
  }
  const addrs = await lookupFn(host, { all: true });
  if (!Array.isArray(addrs) || addrs.length === 0) {
    throw new Error(`Could not resolve host "${host}".`);
  }
  for (const rec of addrs) {
    if (isBlockedIp(rec.address)) {
      throw new Error(`Blocked URL host "${host}" (resolves to private/local IP ${rec.address}).`);
    }
  }
  return parsed;
}

// ── HTML / Entity Helpers ─────────────────────────────────────────────────────

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function htmlToReadableText(html) {
  const raw = String(html || '');
  const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : '';

  const text = decodeHtmlEntities(
    raw
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|template|head)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<\/?(?:p|div|section|article|main|header|footer|aside|nav|h[1-6]|li|tr|blockquote|pre|br|hr)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\r]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { title, text };
}

function combineSignal(callerSignal, timeoutMs = FETCH_TIMEOUT_MS) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (callerSignal && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([callerSignal, timeoutSignal]);
  }
  return callerSignal || timeoutSignal;
}

async function readBoundedText(res, maxBytes = MAX_FETCH_BYTES) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      if (total + chunk.length > maxBytes) {
        chunks.push(chunk.subarray(0, maxBytes - total));
        total = maxBytes;
        break;
      }
      chunks.push(chunk);
      total += chunk.length;
    }
  } finally {
    try { await reader.cancel(); } catch { /* ignore */ }
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

async function safeFetchPage(rawUrl, { signal, fetchFn = fetch, lookupFn = dns.lookup } = {}) {
  let current = await assertSafePublicUrl(rawUrl, lookupFn);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetchFn(current.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: combineSignal(signal),
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error(`Redirect (${res.status}) with no Location header`);
      if (hop === MAX_REDIRECTS) throw new Error(`Too many redirects (>${MAX_REDIRECTS})`);
      current = await assertSafePublicUrl(new URL(loc, current).toString(), lookupFn);
      continue;
    }

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText || ''}`.trim());
    }

    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    const rawBody = await readBoundedText(res);
    if (contentType.includes('html') || /^\s*<!doctype html|^\s*<html/i.test(rawBody)) {
      const { title, text } = htmlToReadableText(rawBody);
      return {
        url: current.toString(),
        title,
        content: text.slice(0, MAX_TEXT_CHARS) || '(no readable text found)',
        truncated: text.length > MAX_TEXT_CHARS,
      };
    }

    return {
      url: current.toString(),
      title: '',
      content: rawBody.slice(0, MAX_TEXT_CHARS) || '(empty response)',
      truncated: rawBody.length > MAX_TEXT_CHARS,
    };
  }
  throw new Error('Redirect loop exceeded limit');
}

// ── Web Search Backends (Official APIs only) ──────────────────────────────────

function resolveOptionalConfig(envName, settingName) {
  const fromEnv = process.env[envName];
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  try {
    const raw = getSetting(settingName);
    const resolved = resolveSecret(raw).trim();
    if (resolved) return resolved;
  } catch { /* config unavailable in isolated tests */ }
  return null;
}

async function searchViaTavily(query, apiKey, maxResults, signal, fetchFn = fetch) {
  const res = await fetchFn('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
    body: JSON.stringify({ api_key: apiKey, query, max_results: maxResults }),
    signal: combineSignal(signal),
  });
  if (!res.ok) throw new Error(`Tavily search failed (${res.status})`);
  const data = await res.json();
  return (data.results || []).slice(0, maxResults).map(r => ({
    title: r.title || '',
    url: r.url || '',
    snippet: String(r.content || '').slice(0, 400),
  }));
}

async function searchViaBrave(query, apiKey, maxResults, signal, fetchFn = fetch) {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
  const res = await fetchFn(url, {
    headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey, 'User-Agent': USER_AGENT },
    signal: combineSignal(signal),
  });
  if (!res.ok) throw new Error(`Brave search failed (${res.status})`);
  const data = await res.json();
  return (data.web?.results || []).slice(0, maxResults).map(r => ({
    title: r.title || '',
    url: r.url || '',
    snippet: String(r.description || '').slice(0, 400),
  }));
}

async function searchViaSearxng(query, baseUrl, maxResults, signal, fetchFn = fetch) {
  const normalized = String(baseUrl || '').replace(/\/+$/, '');
  const url = `${normalized}/search?q=${encodeURIComponent(query)}&format=json`;
  const res = await fetchFn(url, {
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    signal: combineSignal(signal),
  });
  if (!res.ok) throw new Error(`SearXNG search failed (${res.status})`);
  const data = await res.json();
  return (data.results || []).slice(0, maxResults).map(r => ({
    title: r.title || '',
    url: r.url || '',
    snippet: String(r.content || '').slice(0, 400),
  }));
}

async function searchViaOllama(query, ollamaUrl, maxResults, signal, fetchFn = fetch) {
  if (!ollamaUrl) return null;
  const res = await fetchFn(`${ollamaUrl}/api/experimental/web_search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, max_results: maxResults }),
    signal: combineSignal(signal, 8_000),
  });
  if (!res.ok) return null;
  const data = await res.json();
  if (!Array.isArray(data.results) || data.results.length === 0) return null;
  return data.results.slice(0, maxResults).map(r => ({
    title: r.title || '',
    url: r.url || '',
    snippet: String(r.content || '').slice(0, 400),
  }));
}

function localIsoDate(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function unwrapSearchRedirectUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const parsed = new URL(s);
    if (parsed.hostname.endsWith('bing.com') && parsed.pathname.includes('apiclick')) {
      const target = parsed.searchParams.get('url');
      if (target && /^https?:\/\//i.test(target)) return target;
    }
  } catch { /* return raw url */ }
  return s;
}

function extractXmlTag(block, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  if (!m) return '';
  return m[1].replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1').trim();
}

function parseRssItems(xml, maxItems = 5) {
  const raw = String(xml || '');
  if (!raw || !/<item[\s>]/i.test(raw)) return [];
  const items = [];
  const itemRe = /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRe.exec(raw)) !== null && items.length < maxItems) {
    const block = m[1];
    const title = decodeHtmlEntities(extractXmlTag(block, 'title').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    const link = unwrapSearchRedirectUrl(decodeHtmlEntities(extractXmlTag(block, 'link')));
    const desc = decodeHtmlEntities(extractXmlTag(block, 'description').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    const pubRaw = extractXmlTag(block, 'pubDate');
    let published = '';
    if (pubRaw) {
      const dt = new Date(pubRaw);
      if (!Number.isNaN(dt.getTime())) published = dt.toISOString().slice(0, 10);
    }
    if (!title || !/^https?:\/\//i.test(link)) continue;
    items.push({
      title,
      url: link,
      snippet: desc.slice(0, 400),
      ...(published ? { published } : {}),
    });
  }
  return items;
}

async function searchViaPublicNewsRss(query, maxResults, signal, fetchFn = fetch) {
  const fetchRss = async (url) => {
    try {
      const res = await fetchFn(url, {
        headers: { Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8', 'User-Agent': USER_AGENT },
        signal: combineSignal(signal, 8_000),
      });
      if (!res?.ok || typeof res.text !== 'function') return [];
      const xml = await res.text().catch(() => '');
      return parseRssItems(xml, maxResults);
    } catch {
      return [];
    }
  };

  // Bing News RSS exposes direct publisher URLs via its `url` param, making
  // follow-up web_fetch work directly on the article page.
  const bingItems = await fetchRss(
    `https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=rss`,
  );
  if (bingItems.length >= maxResults) return bingItems.slice(0, maxResults);

  const googleItems = await fetchRss(
    `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`,
  );
  const combined = [...bingItems];
  const seen = new Set(combined.map(i => i.url));
  for (const item of googleItems) {
    if (combined.length >= maxResults) break;
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    combined.push(item);
  }
  return combined;
}

async function searchViaPublicApis(query, maxResults, signal, fetchFn = fetch) {
  const results = [];
  const seenUrls = new Set();
  const push = (item) => {
    if (!item?.title || !item?.url || seenUrls.has(item.url) || results.length >= maxResults) return;
    if (/^https?:\/\/duckduckgo\.com\/c\//i.test(item.url)) return;
    seenUrls.add(item.url);
    results.push({
      title: String(item.title).trim(),
      url: String(item.url).trim(),
      snippet: String(item.snippet || '').trim().slice(0, 400),
      ...(item.published ? { published: item.published } : {}),
    });
  };

  // Official DuckDuckGo Instant Answer JSON API
  const ddgTask = fetchFn(
    `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`,
    { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, signal: combineSignal(signal, 8_000) },
  )
    .then(async (res) => {
      if (!res.ok && res.status !== 202) return null;
      return res.json().catch(() => null);
    })
    .catch(() => null);

  // Official public news/article RSS feeds (fresh events, guides, releases)
  const rssTask = searchViaPublicNewsRss(query, maxResults, signal, fetchFn);

  // Official Wikipedia MediaWiki Search JSON API
  const wikiTask = fetchFn(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=${maxResults}`,
    { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, signal: combineSignal(signal, 8_000) },
  )
    .then(async (res) => (res.ok ? res.json().catch(() => null) : null))
    .catch(() => null);

  const [ddg, rss, wiki] = await Promise.all([ddgTask, rssTask, wikiTask]);

  if (ddg) {
    if (ddg.Abstract && ddg.AbstractURL) {
      push({ title: ddg.Heading || query, url: ddg.AbstractURL, snippet: ddg.Abstract });
    }
    for (const r of ddg.Results || []) {
      if (r.FirstURL && r.Text) push({ title: r.Text.split(' - ')[0], url: r.FirstURL, snippet: r.Text });
    }
  }

  for (const item of rss || []) {
    push(item);
  }

  if (ddg) {
    for (const t of ddg.RelatedTopics || []) {
      if (t.FirstURL && t.Text) {
        push({ title: t.Text.split(' - ')[0], url: t.FirstURL, snippet: t.Text });
      } else if (Array.isArray(t.Topics)) {
        for (const sub of t.Topics) {
          if (sub.FirstURL && sub.Text) push({ title: sub.Text.split(' - ')[0], url: sub.FirstURL, snippet: sub.Text });
        }
      }
    }
  }

  for (const hit of wiki?.query?.search || []) {
    if (!hit.title) continue;
    const cleanSnippet = decodeHtmlEntities(String(hit.snippet || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    push({
      title: hit.title,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.title.replace(/ /g, '_'))}`,
      snippet: cleanSnippet,
    });
  }

  return results;
}

module.exports = {
  // ── Web search ───────────────────────────────────────────────────────────────
  web_search: {
    group: 'web_search',
    definition: {
      type: 'function',
      function: {
        name: 'web_search',
        description: 'Search the web for information, facts, and reference URLs. Combine with web_fetch to read specific pages in full.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'The search query' },
            max_results: { type: 'number', description: 'Maximum results to return (default: 5, max: 10)' },
          },
          required: ['query'],
        },
      },
    },
    async handler({ query, max_results = 5 }, { ollamaUrl, signal } = {}) {
      const q = String(query || '').trim();
      if (!q) return { error: 'query is required' };
      const limit = Math.min(10, Math.max(1, Number(max_results) || 5));

      const today = localIsoDate();
      const errors = [];

      // 1. Dedicated search APIs if configured (Tavily, Brave, SearXNG)
      const tavilyKey = resolveOptionalConfig('TAVILY_API_KEY', 'tavily_api_key');
      if (tavilyKey) {
        try {
          const results = await searchViaTavily(q, tavilyKey, limit, signal);
          return results.length
            ? { provider: 'tavily', today, results }
            : { provider: 'tavily', today, results: [], message: 'No results found.' };
        } catch (err) {
          errors.push(err.message);
        }
      }

      const braveKey = resolveOptionalConfig('BRAVE_API_KEY', 'brave_api_key');
      if (braveKey) {
        try {
          const results = await searchViaBrave(q, braveKey, limit, signal);
          return results.length
            ? { provider: 'brave', today, results }
            : { provider: 'brave', today, results: [], message: 'No results found.' };
        } catch (err) {
          errors.push(err.message);
        }
      }

      const searxngUrl = resolveOptionalConfig('SEARXNG_URL', 'searxng_url');
      if (searxngUrl) {
        try {
          const results = await searchViaSearxng(q, searxngUrl, limit, signal);
          return results.length
            ? { provider: 'searxng', today, results }
            : { provider: 'searxng', today, results: [], message: 'No results found.' };
        } catch (err) {
          errors.push(err.message);
        }
      }

      // 2. Ollama web search if active & funded (silently skipped on 401/402/404)
      try {
        const ollamaResults = await searchViaOllama(q, ollamaUrl, limit, signal);
        if (Array.isArray(ollamaResults) && ollamaResults.length > 0) {
          return { provider: 'ollama', today, results: ollamaResults };
        }
      } catch (err) {
        errors.push(`Ollama: ${err.message}`);
      }

      // 3. Zero-config public APIs (News RSS + DuckDuckGo Instant Answer + Wikipedia)
      try {
        const publicResults = await searchViaPublicApis(q, limit, signal);
        if (publicResults.length > 0) {
          return {
            provider: 'public_api',
            today,
            results: publicResults,
            note: 'Results from built-in public search (News RSS + DuckDuckGo + Wikipedia). Use web_fetch on relevant URLs for full details, or configure Brave Search, Tavily, or SearXNG in Settings → Integrations for full web indexing.',
          };
        }
      } catch (err) {
        errors.push(err.message);
      }

      if (errors.length > 0) {
        return { error: `Web search returned no results (${errors.join('; ')}). Configure Brave Search, Tavily, or SearXNG in Settings → Integrations for full web search.` };
      }
      return { today, results: [], message: 'No results found. Try a broader query or use web_fetch with a direct URL.' };
    },
  },

  // ── Web fetch ────────────────────────────────────────────────────────────────
  web_fetch: {
    group: 'web_search',
    definition: {
      type: 'function',
      function: {
        name: 'web_fetch',
        description: 'Fetch and read the readable text content of a public web page by URL (http/https).',
        parameters: {
          type: 'object',
          properties: { url: { type: 'string', description: 'The public http:// or https:// URL to fetch' } },
          required: ['url'],
        },
      },
    },
    async handler({ url }, { signal } = {}) {
      const target = String(url || '').trim();
      if (!target) return { error: 'url is required' };
      try {
        return await safeFetchPage(target, { signal });
      } catch (err) {
        return { error: `Web fetch failed: ${err.message}`, url: target };
      }
    },
  },
};

module.exports._test = {
  isBlockedIp,
  isBlockedIpv4,
  isBlockedIpv6,
  assertSafePublicUrl,
  htmlToReadableText,
  safeFetchPage,
  searchViaPublicApis,
  searchViaPublicNewsRss,
  parseRssItems,
  unwrapSearchRedirectUrl,
};
