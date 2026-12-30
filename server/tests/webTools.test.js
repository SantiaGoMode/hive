const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const webTools = require('../lib/tools/webTools');
const {
  isBlockedIp,
  assertSafePublicUrl,
  htmlToReadableText,
  safeFetchPage,
  searchViaPublicApis,
} = webTools._test;

describe('webTools — SSRF protection', () => {
  it('blocks loopback, private RFC1918, metadata, CGNAT, and IPv4-mapped IPv6 addresses', () => {
    for (const ip of [
      '127.0.0.1', '127.255.255.1', '10.0.0.1', '172.16.0.5', '192.168.1.10',
      '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fc00::1',
      'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
    ]) {
      assert.equal(isBlockedIp(ip), true, `expected ${ip} to be blocked`);
    }
    assert.equal(isBlockedIp('93.184.216.34'), false);
    assert.equal(isBlockedIp('1.1.1.1'), false);
    assert.equal(isBlockedIp('2606:2800:220:1:248:1893:25c8:1946'), false);
  });

  it('rejects non-http protocols, localhost, private DNS answers, and redirects to private hosts', async () => {
    await assert.rejects(() => assertSafePublicUrl('file:///etc/passwd'), /protocol/i);
    await assert.rejects(() => assertSafePublicUrl('http://localhost:3001/api/agents'), /local\/private/i);
    await assert.rejects(() => assertSafePublicUrl('http://169.254.169.254/latest/meta-data/'), /Blocked IP/i);

    const privateLookup = async () => [{ address: '127.0.0.1', family: 4 }];
    await assert.rejects(() => assertSafePublicUrl('https://rebind.example', privateLookup), /private\/local IP/i);

    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const fakeRedirectFetch = async () => ({
      status: 302,
      ok: false,
      headers: new Headers({ location: 'http://127.0.0.1:3001/api/config' }),
    });
    await assert.rejects(
      () => safeFetchPage('https://example.com/start', { fetchFn: fakeRedirectFetch, lookupFn: publicLookup }),
      /Blocked IP/i,
    );
  });
});

describe('webTools — HTML extraction, safeFetchPage & public API search', () => {
  it('strips scripts/styles and extracts title and clean readable text', () => {
    const html = `<!doctype html><html><head><title>Hive &amp; Docs</title><style>body{color:red}</style></head>
      <body><script>alert(1)</script><h1>Welcome</h1><p>Local-first &quot;coworkers&quot;.</p></body></html>`;
    const { title, text } = htmlToReadableText(html);
    assert.equal(title, 'Hive & Docs');
    assert.match(text, /Welcome/);
    assert.match(text, /Local-first "coworkers"\./);
    assert.doesNotMatch(text, /alert|color:red/);
  });

  it('fetches public HTML and plain JSON cleanly via safeFetchPage', async () => {
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const fakeFetch = async () => ({
      status: 200,
      ok: true,
      headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
      text: async () => '<html><head><title>Test Page</title></head><body><p>Hello world</p></body></html>',
    });
    const out = await safeFetchPage('https://example.com/docs', { fetchFn: fakeFetch, lookupFn: publicLookup });
    assert.equal(out.title, 'Test Page');
    assert.match(out.content, /Hello world/);
    assert.equal(out.truncated, false);
  });

  it('combines DuckDuckGo Instant Answer and Wikipedia JSON APIs and skips DDG category stubs', async () => {
    const fakeFetch = async (url) => {
      if (url.includes('api.duckduckgo.com')) {
        return {
          status: 202,
          ok: false,
          json: async () => ({
            Heading: 'Node.js',
            Abstract: 'Node.js is a JavaScript runtime.',
            AbstractURL: 'https://en.wikipedia.org/wiki/Node.js',
            RelatedTopics: [
              { FirstURL: 'https://duckduckgo.com/c/JS_Category', Text: 'Category stub' },
              { FirstURL: 'https://nodejs.org/', Text: 'Node.js Official - Home page' },
            ],
          }),
        };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({
          query: {
            search: [
              { title: 'Node.js', snippet: 'Duplicate URL should dedupe' },
              { title: 'V8 (JavaScript engine)', snippet: 'Open-source <span>JavaScript</span> engine' },
            ],
          },
        }),
      };
    };

    const results = await searchViaPublicApis('Node.js', 5, null, fakeFetch);
    assert.equal(results.length, 3);
    assert.equal(results[0].url, 'https://en.wikipedia.org/wiki/Node.js');
    assert.equal(results[1].url, 'https://nodejs.org/');
    assert.equal(results[2].title, 'V8 (JavaScript engine)');
    assert.equal(results[2].snippet, 'Open-source JavaScript engine');
    assert.ok(!results.some(r => r.url.includes('duckduckgo.com/c/')));
  });
});
