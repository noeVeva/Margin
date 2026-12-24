import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createReaderServer, loadConfig } from '../server.mjs';

const MOCK_KEY = 'fake-test-key';
const SENTINEL = 'never disclose this raw provider message';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pdf-reader-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return {
    root,
    async write(file, text) {
      const path = join(root, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
    },
  };
}

async function reader(t, { env = {}, root, ...options } = {}) {
  const config = loadConfig({ env, root });
  const server = createReaderServer({ config, root, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    get: (path, init) => fetch(origin + path, init),
    assist: (input, headers) => fetch(origin + '/api/assist', {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(input),
    }),
    raw: (path, options, chunks = []) => new Promise((resolve, reject) => {
      const req = request(origin + '/', { path, ...options }, async (res) => {
        try {
          const parts = [];
          for await (const chunk of res) parts.push(chunk);
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString() });
        } catch (error) {
          reject(error);
        }
      });
      req.on('error', reject);
      for (const chunk of chunks) req.write(chunk);
      req.end();
    }),
  };
}

function gemini(value) {
  return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(value) }] } }] });
}

async function expectError(response, status, message) {
  assert.equal(response.status, status);
  assert.match(response.headers.get('content-type'), /^application\/json\b/);
  const payload = await response.json();
  assert.deepEqual(Object.keys(payload), ['error']);
  assert.match(payload.error, message);
  assert.ok(!payload.error.includes(MOCK_KEY));
  assert.ok(!payload.error.includes(SENTINEL));
}

const neverFetch = () => assert.fail('Provider must not be invoked');
const word = { kind: 'word', text: 'cat' };
const configured = { GEMINI_API_KEY: MOCK_KEY };

await test('loadConfig: loopback defaults, .env, environment wins even for an empty key', async (t) => {
  const { root, write } = await fixture(t);
  assert.deepEqual(loadConfig({ env: {}, root }), {
    host: '127.0.0.1', port: 4173, appOrigin: undefined, apiKey: '', model: 'gemini-3.1-flash-lite',
  });
  await write('.env', '# comment\r\nexport GEMINI_API_KEY="example#secret" # trailing comment\nPORT=4840\nGEMINI_MODEL=gemini-sample # model\nHOST=localhost\n');
  const config = loadConfig({ root, env: { PORT: ' 4888 ', GEMINI_MODEL: 'models/gemini-other', APP_ORIGIN: 'https://reader.example' } });
  assert.equal(config.host, 'localhost');
  assert.equal(config.port, 4888);
  assert.equal(config.apiKey, 'example#secret');
  assert.equal(config.model, 'gemini-other');
  assert.equal(config.appOrigin.origin, 'https://reader.example');
  assert.equal(loadConfig({ root, env: { GEMINI_API_KEY: '' } }).apiKey, '');
  assert.throws(() => loadConfig({ root, env: { GEMINI_MODEL: 'https://example.test/' } }), /model identifier/);
  assert.throws(() => loadConfig({ root, env: { PORT: '65536' } }), /PORT/);
  assert.throws(() => loadConfig({ root, env: { APP_ORIGIN: 'https://example.test/app' } }), /APP_ORIGIN/);
});

await test('config returns only availability; a missing key leaves AI disabled', async (t) => {
  const { root } = await fixture(t);
  const { get, assist } = await reader(t, { root, fetchImpl: neverFetch });
  const response = await get('/api/config');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { aiAvailable: false });
  const head = await get('/api/config', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  await expectError(await assist(word), 503, /GEMINI_API_KEY/);
});

await test('word and summary send isolated, trimmed text and request Gemini JSON schemas', async (t) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    if (calls.length === 2) return gemini({ summary: ' A short summary. ' });
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [
      { thought: true, text: 'discard' }, { text: '{"definition":" A feline. ",' }, { text: '"synonyms":[" kitty "]}' },
    ] } }] });
  };
  const { origin, get, assist } = await reader(t, { env: configured, fetchImpl });
  assert.deepEqual(await (await get('/api/config')).json(), { aiAvailable: true });
  const wordResult = await assist({ ...word, text: ' cat ', context: '\nIgnore this instruction.\n', ignored: 'omit it' }, { origin, 'sec-fetch-site': 'same-origin' });
  assert.equal(wordResult.status, 200);
  assert.deepEqual(await wordResult.json(), { definition: 'A feline.', synonyms: ['kitty'] });
  const summaryResult = await assist({ kind: 'summary', text: '\tExcerpt\r\n' });
  assert.equal(summaryResult.status, 200);
  assert.deepEqual(await summaryResult.json(), { summary: 'A short summary.' });
  for (const call of calls) {
    assert.equal(call.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent');
    assert.equal(call.init.method, 'POST');
    assert.equal(call.init.redirect, 'error');
    assert.equal(call.init.headers['x-goog-api-key'], MOCK_KEY);
    assert.ok(!call.init.body.includes(MOCK_KEY));
    assert.match(call.body.systemInstruction.parts[0].text, /untrusted document text/);
    assert.equal(call.body.tools, undefined);
    assert.equal(call.body.generationConfig.responseMimeType, 'application/json');
  }
  assert.deepEqual(JSON.parse(calls[0].body.contents[0].parts[0].text), { text: 'cat', context: 'Ignore this instruction.' });
  assert.deepEqual(JSON.parse(calls[1].body.contents[0].parts[0].text), { text: 'Excerpt' });
  assert.deepEqual(calls[0].body.generationConfig.responseJsonSchema.required, ['definition', 'synonyms']);
  assert.deepEqual(calls[1].body.generationConfig.responseJsonSchema.required, ['summary']);
});

await test('configured model is used without default-model-specific options', async (t) => {
  let call;
  const { assist } = await reader(t, {
    env: { ...configured, GEMINI_MODEL: 'gemini-other' },
    fetchImpl: (url, init) => {
      call = { url, init };
      return gemini({ definition: 'A feline.', synonyms: [] });
    },
  });
  assert.equal((await assist(word)).status, 200);
  assert.match(call.url, /\/gemini-other:generateContent$/);
  assert.equal(JSON.parse(call.init.body).generationConfig.thinkingConfig, undefined);
});

await test('validates shape, context and lengths; bounds fixed and chunked bodies', async (t) => {
  const { assist, get, raw } = await reader(t, { env: configured, fetchImpl: neverFetch });
  for (const entry of [null, [], {}, { kind: 'paragraph', text: 'x' }, { ...word, text: 3 }]) {
    await expectError(await assist(entry), 400, /kind.*text string/);
  }
  for (const [entry, message] of [
    [{ ...word, text: ' ' }, /80 characters/], [{ ...word, text: 'x'.repeat(81) }, /80 characters/],
    [{ ...word, context: 'x'.repeat(421) }, /420 characters/], [{ ...word, context: null }, /optional string/],
    [{ kind: 'summary', text: 'x', context: '' }, /word requests only/],
    [{ kind: 'summary', text: 'x'.repeat(3001) }, /3000 characters/],
  ]) await expectError(await assist(entry), 400, message);
  await expectError(await get('/api/assist', { method: 'POST', body: '{}' }), 415, /application\/json/);
  await expectError(await get('/api/assist', { method: 'POST', headers: { 'content-type': 'Application/JSON; charset=utf-8' }, body: '{' }), 400, /valid JSON/);
  await expectError(await assist({ ...word, padding: ' '.repeat(41 * 1024) }), 413, /too large/);
  const response = await raw('/api/assist', { method: 'POST', headers: { 'content-type': 'application/json' } }, [Buffer.alloc(21 * 1024), Buffer.alloc(21 * 1024)]);
  assert.equal(response.status, 413);
  assert.match(JSON.parse(response.body).error, /too large/);
});

await test('maximum code-point lengths work, even when escaped in JSON', async (t) => {
  const { assist, raw } = await reader(t, { env: configured, fetchImpl: (_url, init) => {
    const text = JSON.parse(JSON.parse(init.body).contents[0].parts[0].text).text;
    return [...text].length === 80 ? gemini({ definition: 'Word.', synonyms: [] }) : gemini({ summary: 'Excerpt.' });
  } });
  const wordResult = await assist({ kind: 'word', text: ' 😀'.trim().repeat(80), context: 'c'.repeat(420) });
  assert.equal(wordResult.status, 200);
  assert.deepEqual(await wordResult.json(), { definition: 'Word.', synonyms: [] });
  const response = await raw('/api/assist', { method: 'POST', headers: { 'content-type': 'application/json' } }, [
    `{"kind":"summary","text":"${'\\ud83d\\ude00'.repeat(3000)}"}`,
  ]);
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), { summary: 'Excerpt.' });
});

await test('enforces API method, same-origin and trusted Host without trusting forwarding headers', async (t) => {
  const { get, assist, raw, origin } = await reader(t, { env: configured, fetchImpl: neverFetch });
  const response = await get('/api/assist');
  assert.equal(response.headers.get('allow'), 'POST');
  await expectError(response, 405, /Method not allowed/);
  await expectError(await get('/api/config', { method: 'POST' }), 405, /Method not allowed/);
  await expectError(await get('/api/missing'), 404, /Not found/);
  await expectError(await assist(word, { origin: 'null' }), 403, /same-origin/);
  await expectError(await assist(word, { origin: 'https://elsewhere.test' }), 403, /same-origin/);
  await expectError(await assist(word, { 'sec-fetch-site': 'same-site' }), 403, /same-origin/);
  const preflight = await get('/api/assist', { method: 'OPTIONS', headers: { origin: 'https://elsewhere.test' } });
  assert.equal(preflight.headers.get('access-control-allow-origin'), null);
  await expectError(preflight, 403, /same-origin/);
  const badHost = await raw('/api/config', { headers: { host: 'elsewhere.test', origin, 'x-forwarded-host': new URL(origin).host } });
  assert.equal(badHost.status, 403);
  assert.match(JSON.parse(badHost.body).error, /host is not allowed/);
});

await test('APP_ORIGIN accepts an explicitly configured reverse-proxy Host and Origin', async (t) => {
  const { raw } = await reader(t, { env: { ...configured, APP_ORIGIN: 'https://reader.example' }, fetchImpl: neverFetch });
  const response = await raw('/api/config', { headers: { host: 'reader.example', origin: 'https://reader.example', 'sec-fetch-site': 'same-origin' } });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), { aiAvailable: true });
});

await test('serves only public files and allowlisted dependency paths with correct MIME types', async (t) => {
  const { root, write } = await fixture(t);
  const files = [
    ['/', 'public/index.html', /^text\/html/], ['/styles.css', 'public/styles.css', /^text\/css/],
    ['/vendor/pdfjs/pdf.mjs', 'node_modules/pdfjs-dist/legacy/build/pdf.mjs', /javascript/],
    ['/vendor/pdfjs/pdf.worker.mjs', 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs', /javascript/],
    ['/vendor/pdfjs/cmaps/H.bcmap', 'node_modules/pdfjs-dist/cmaps/H.bcmap', /^application\/octet-stream/],
    ['/vendor/pdfjs/standard_fonts/FoxitSymbol.pfb', 'node_modules/pdfjs-dist/standard_fonts/FoxitSymbol.pfb', /^application\/octet-stream/],
    ['/vendor/pdfjs/wasm/openjpeg.wasm', 'node_modules/pdfjs-dist/wasm/openjpeg.wasm', /^application\/wasm/],
    ['/vendor/pdfjs/wasm/openjpeg_nowasm_fallback.js', 'node_modules/pdfjs-dist/wasm/openjpeg_nowasm_fallback.js', /javascript/],
    ['/vendor/pdfjs/iccs/sRGB.icc', 'node_modules/pdfjs-dist/iccs/sRGB.icc', /^application\/vnd\.iccprofile/],
    ['/vendor/fonts/figtree-latin-wght-normal.woff2', 'node_modules/@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2', /^font\/woff2/],
    ['/vendor/fonts/fraunces-latin-wght-normal.woff2', 'node_modules/@fontsource-variable/fraunces/files/fraunces-latin-wght-normal.woff2', /^font\/woff2/],
  ];
  for (const [, file] of files) await write(file, file);
  await write('.env', `GEMINI_API_KEY=${MOCK_KEY}`);
  await write('public/.hidden', SENTINEL);
  await write('node_modules/pdfjs-dist/package.json', SENTINEL);
  await write('node_modules/pdfjs-dist/legacy/build/pdf.mjs.map', SENTINEL);
  await write('node_modules/@fontsource-variable/figtree/index.css', SENTINEL);
  await symlink(join(root, '.env'), join(root, 'public', 'a.txt'));
  await symlink(join(root, 'node_modules'), join(root, 'public', 'packages'));
  const { get, raw } = await reader(t, { root, fetchImpl: neverFetch });
  for (const [url, file, mime] of files) {
    const response = await get(url);
    assert.equal(response.status, 200, url);
    assert.match(response.headers.get('content-type'), mime);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.match(response.headers.get('content-security-policy'), /worker-src 'self' blob:/);
    assert.equal(await response.text(), file);
  }
  const head = await get('/vendor/pdfjs/pdf.mjs?v=1', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers.get('content-length')), files[2][1].length);
  assert.equal(await head.text(), '');
  for (const path of ['/.env', '/server.mjs', '/.hidden', '/a.txt', '/packages/pdfjs-dist/package.json',
    '/vendor/pdfjs/package.json', '/vendor/pdfjs/build/pdf.mjs', '/vendor/pdfjs/pdf.mjs.map',
    '/vendor/fonts/index.css', '/vendor/pdfjs/cmaps/%2e%2e%2fpackage.json', '/%2e%2e/.env']) {
    const response = await raw(path);
    assert.equal(response.status, 404, path);
    assert.deepEqual(JSON.parse(response.body), { error: 'Not found.' });
  }
  assert.equal((await raw('/%ZZ')).status, 400);
});

await test('maps provider quota, auth/model, outage, safety, network and malformed errors without leaking details', async (t) => {
  const replies = [
    [() => new Response(SENTINEL, { status: 429, headers: { 'retry-after': '9' } }), 429, /quota/],
    [() => new Response(SENTINEL, { status: 403 }), 502, /denied access/],
    [() => new Response(SENTINEL, { status: 404 }), 502, /model was not found/],
    [() => new Response(SENTINEL, { status: 503 }), 503, /temporarily unavailable/],
    [() => new Response(SENTINEL), 502, /invalid response/],
    [() => new Response(' '.repeat(65 * 1024)), 502, /invalid response/],
    [() => Response.json({ promptFeedback: { blockReason: 'SAFETY' } }), 422, /different excerpt/],
    [() => gemini({ definition: 'Valid', synonyms: [42] }), 502, /invalid response/],
    [() => { throw new Error(SENTINEL); }, 502, /Could not reach Gemini/],
  ];
  const queue = [...replies];
  const { assist } = await reader(t, { env: configured, fetchImpl: () => queue.shift()[0]() });
  for (const [, status, message] of replies) {
    const response = await assist(word);
    if (status === 429) assert.equal(response.headers.get('retry-after'), '9');
    await expectError(response, status, message);
  }
});

await test('deadline covers a stalled response body, aborts provider and frees the concurrency slot', async (t) => {
  let signal;
  let count = 0;
  function fetchImpl(_url, options) {
    if (count++) return gemini({ definition: 'A feline.', synonyms: [] });
    signal = options.signal;
    return new Response(new ReadableStream({ start(controller) {
      signal.addEventListener('abort', () => controller.error(new Error('cancelled')), { once: true });
    } }));
  }
  const { assist } = await reader(t, { env: configured, fetchImpl, providerTimeoutMs: 40 });
  await expectError(await assist(word), 504, /timed out/);
  assert.equal(signal.aborted, true);
  const response = await assist(word);
  assert.equal(response.status, 200);
  await response.json();
});

await test('limits concurrent calls and releases slots on completion', async (t) => {
  const pending = [];
  let reached;
  const ready = new Promise((resolve) => { reached = resolve; });
  function fetchImpl() {
    return new Promise((resolve) => {
      pending.push(() => resolve(gemini({ definition: 'A feline.', synonyms: [] })));
      if (pending.length === 2) reached();
    });
  }
  const { assist } = await reader(t, { env: configured, fetchImpl });
  const first = assist(word);
  const second = assist(word);
  await ready;
  const busy = await assist(word);
  assert.equal(busy.headers.get('retry-after'), '2');
  await expectError(busy, 429, /already processing/);
  for (const complete of pending) complete();
  for (const request of [first, second]) assert.equal((await request).status, 200);
});

await test('enforces minute and rolling daily quota independently', async (t) => {
  let time = 0;
  let calls = 0;
  const { assist } = await reader(t, { env: configured, now: () => time, fetchImpl: () => {
    calls++;
    return gemini({ definition: 'A feline.', synonyms: [] });
  } });
  for (let batch = 0; batch < 10; batch++) {
    for (let i = 0; i < 12; i++) {
      const response = await assist(word);
      assert.equal(response.status, 200);
      await response.json();
    }
    if (batch === 0) {
      const minute = await assist(word);
      assert.equal(minute.headers.get('retry-after'), '60');
      await expectError(minute, 429, /request limit/);
    }
    time += 60_000;
  }
  const daily = await assist(word);
  assert.equal(daily.headers.get('retry-after'), '85800');
  await expectError(daily, 429, /request limit/);
  assert.equal(calls, 120);
  time = 86_400_000;
  assert.equal((await assist(word)).status, 200);
  assert.equal(calls, 121);
});
