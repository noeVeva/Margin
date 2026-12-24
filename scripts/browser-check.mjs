import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { PDFDocument, degrees, StandardFonts } from 'pdf-lib';
import { chromium } from 'playwright';
import { createReaderServer } from '../server.mjs';

const artifactDir = process.env.MARGIN_SCREENSHOTS;
const sampleFile = new URL('../public/field-notes.pdf', import.meta.url);
const events = [];
const providerCalls = [];
let mockReply = 'ok';
let release;
const gate = () => new Promise(resolve => { release = resolve; });
let blocked;
const apiKey = 'browser-test-key-not-a-real-secret';
const upstream = async (url, request) => {
  assert.equal(request.headers['x-goog-api-key'], apiKey);
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent');
  const data = JSON.parse(request.body);
  providerCalls.push(JSON.parse(data.contents[0].parts[0].text));
  if (blocked) await blocked;
  if (mockReply === 'quota') return new Response('{}', {status:429});
  const payload = data.generationConfig.responseJsonSchema.properties.definition
    ? {definition:'Mock: the upper leafy layer of a tree.', synonyms:['crown', 'treetop']}
    : {summary:'Mock: street trees provide shade and cool the air.'};
  return Response.json({candidates:[{finishReason:'STOP', content:{parts:[{text:JSON.stringify(payload)}]}}]});
};
async function start(key = '') {
  const server = createReaderServer({ config:{host:'127.0.0.1', apiKey:key, model:'gemini-3.1-flash-lite'}, fetchImpl:upstream });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return {server, origin:`http://127.0.0.1:${server.address().port}`};
}
async function stop(server) {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
async function waitText(page, selector, text) {
  await page.waitForFunction(([selector,text]) => document.querySelector(selector)?.textContent.includes(text), [selector,text]);
}
async function waitReady(page) {
  await page.locator('.textLayer span').first().waitFor({state:'visible'});
  await page.locator('#viewer[aria-busy=false]').waitFor();
}
async function shot(page, name) {
  if (artifactDir) {
    await mkdir(artifactDir, {recursive:true});
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({path:resolve(artifactDir, name), fullPage:true, animations:'disabled'});
  }
}
async function selectPoint(page, text, token, end = false) {
  return page.locator('.textLayer span').filter({hasText:text}).first().evaluate((span, {token,end}) => {
    const node = span.firstChild;
    const offset = node.data.indexOf(token);
    if (offset < 0) throw new Error('Selection target not found');
    const range = new Range(); range.setStart(node, offset); range.setEnd(node, offset + token.length);
    const rect = range.getBoundingClientRect();
    return {x:end ? rect.right - 2 : rect.left + Math.min(4, rect.width / 2), y:rect.top + rect.height / 2};
  }, {token,end});
}
async function makeFixture(blank = false) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([420,500]);
  page.drawRectangle({x:30,y:415,width:80,height:35});
  if (!blank) {
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    page.drawText('A river bank held the water. The bank offered a loan.', {x:35,y:375,size:13,font});
    page.setRotation(degrees(90));
  }
  return Buffer.from(await pdf.save());
}

let launch = {};
if (process.env.MARGIN_CHROMIUM_MODULE) {
  // Optional for restricted Linux containers without the Playwright browser install.
  const {default: external} = await import(process.env.MARGIN_CHROMIUM_MODULE);
  launch = {executablePath:await external.executablePath(), args:external.args.filter(arg => arg !== '--single-process')};
} else if (process.env.CHROMIUM_EXECUTABLE) {
  launch = {executablePath:process.env.CHROMIUM_EXECUTABLE};
}
const local = await start();
let browser, ai;
try {
  browser = await chromium.launch(launch);
  console.log(`Chromium ${browser.version()}`);
  const page = await browser.newPage({viewport:{width:1440,height:1000}, reducedMotion:'reduce'});
  page.setDefaultTimeout(6500);
  const problems = [];
  const watch = page => {
    page.on('pageerror', error => problems.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error' && !message.text().includes('429')) problems.push(message.text());
    });
    page.on('request', request => events.push({url:request.url(), method:request.method(), payload:request.postData()}));
  };
  watch(page);
  page.on('response', response => { if (response.status() >= 400) console.log(`HTTP ${response.status()} ${new URL(response.url()).pathname}`); });
  await page.goto(local.origin);
  try { await waitReady(page); }
  catch (error) {
    console.error({ problems, viewer:await page.locator('#viewer-state').textContent(), note:await page.locator('#reader-message').textContent() });
    await shot(page, 'margin-debug.png'); throw error;
  }
  await page.waitForFunction(() => document.querySelector('#ai-note').textContent.includes('not configured'));
  assert.equal(await page.innerText('#page-label'), '1 / 2');
  assert.equal(await page.locator('#gemini-toggle').isDisabled(), true);
  assert.ok(await page.locator('.pdf-sheet canvas').evaluate(canvas => {
    const {data} = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    return data.some((pixel, i) => i % 4 === 0 && pixel < 150);
  }), 'PDF canvas contains rendered ink');
  await shot(page, 'margin-preview.png');
  console.log('PASS 1: real PDF.js canvas and text layer; default local mode');

  const introLine = page.locator('.textLayer span').filter({hasText:'On a hot afternoon'}).first();
  await introLine.scrollIntoViewIfNeeded();
  const word = await selectPoint(page, 'On a hot afternoon', 'canopy');
  await page.mouse.dblclick(word.x + 4, word.y);
  await waitText(page, '#assist-output', 'The leafy upper part');
  await waitText(page, '#assist-output', 'the sidewalk feel noticeably cooler.');
  assert.equal(await page.evaluate(() => getSelection().toString()), 'canopy');
  assert.equal(await page.locator('.synonym-list li').count(), 3);
  console.log('PASS 2: physical double-click selects a word, with cross-line context and synonyms');
  await shot(page, 'margin-word.png');

  const tail = page.locator('.textLayer span').filter({hasText:'evaporates from their leaves.'}).first();
  await tail.scrollIntoViewIfNeeded();
  const head = await selectPoint(page, 'On a hot afternoon', 'On a');
  const end = await selectPoint(page, 'evaporates from their leaves.', 'their leaves.', true);
  await page.mouse.move(head.x, head.y);
  await page.mouse.down(); await page.mouse.move(end.x, end.y, {steps:15}); await page.mouse.up();
  await waitText(page, '#assist-output', 'LOCAL EXCERPT');
  assert.ok((await page.evaluate(() => getSelection().toString())).includes('pavement'));
  console.log('PASS 3: physical drag across PDF lines generates a labeled local excerpt');

  await page.getByRole('button',{name:'Next page'}).click();
  await waitText(page, '.textLayer', 'After the rain');
  assert.equal(await page.innerText('#page-label'), '2 / 2');
  const zoomBefore = await page.innerText('#zoom-label');
  await page.getByRole('button',{name:'Zoom in'}).click(); await waitReady(page);
  assert.notEqual(await page.innerText('#zoom-label'), zoomBefore);
  await page.getByRole('button',{name:'Fit to width'}).click(); await waitReady(page);
  assert.equal(await page.getByRole('button',{name:'Fit to width'}).getAttribute('aria-pressed'), 'true');
  const fitGap = await page.evaluate(() => {
    const viewer = document.querySelector('#viewer');
    const gutter = parseFloat(getComputedStyle(viewer).getPropertyValue('--page-gutter'));
    return viewer.clientWidth - 2 * gutter - document.querySelector('.pdf-sheet').getBoundingClientRect().width;
  });
  assert.ok(Math.abs(fitGap) < 2, `fit-to-width leaves only the page gutters, got ${fitGap}`);
  await page.getByRole('button',{name:'Look up “canopy”'}).click();
  await waitText(page, '#assist-output', 'SAMPLE NOTE');
  assert.equal(await page.innerText('#page-label'), '1 / 2');
  await page.getByRole('button',{name:'Privacy',exact:true}).click();
  await page.getByRole('dialog').waitFor(); await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({state:'hidden'});
  console.log('PASS 4: pagination, fit/zoom, reset to sample page, and privacy dialog');

  const input = page.locator('#pdf-input');
  await input.setInputFiles({name:'wrong.pdf',mimeType:'application/pdf',buffer:Buffer.from('not a pdf')});
  await waitText(page, '#reader-message', 'does not look like a PDF');
  await input.setInputFiles({name:'private-rotated.pdf',mimeType:'application/pdf',buffer:await makeFixture()});
  await waitText(page, '.textLayer', 'offered a loan');
  assert.equal(await page.innerText('#file-name'), 'private-rotated.pdf');
  const rotatedPoint = await page.locator('.textLayer span').filter({hasText:'offered a loan'}).first().evaluate(span => {
    const node = span.firstChild, at = node.data.lastIndexOf('bank');
    const range = new Range(); range.setStart(node,at); range.setEnd(node,at+4);
    const r = range.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};
  });
  await page.mouse.dblclick(rotatedPoint.x, rotatedPoint.y);
  await waitText(page, '#assist-output', 'The bank offered a loan.');
  await waitText(page, '#assist-output', 'WORD LOOKUP UNAVAILABLE');
  const blank = [...await makeFixture(true)];
  await page.locator('#viewer').evaluate((viewer, bytes) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(bytes)], 'scan.pdf', {type:'application/pdf'}));
    viewer.dispatchEvent(new DragEvent('drop', {bubbles:true,cancelable:true,dataTransfer:dt}));
  }, blank);
  await page.locator('.pdf-sheet canvas').waitFor();
  await waitText(page, '#reader-message', 'OCR is not included');
  assert.equal(await page.innerText('#file-name'), 'scan.pdf');
  await page.getByRole('button',{name:'Open sample'}).click(); await waitReady(page);
  assert.equal(events.filter(event => event.method === 'POST').length, 0);
  assert.ok(events.every(event => !event.url.includes('private-rotated.pdf') && !event.url.includes('scan.pdf')));
  console.log('PASS 5: invalid file, private rotated upload, repeated word context, drag-and-drop, no-text notice, and zero upload POSTs');

  const mobile = await browser.newPage({viewport:{width:390,height:844}, isMobile:true, hasTouch:true, deviceScaleFactor:1, reducedMotion:'reduce'});
  mobile.setDefaultTimeout(6500); watch(mobile);
  await mobile.goto(local.origin); await waitReady(mobile);
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 390);
  await shot(mobile, 'margin-mobile.png');
  await mobile.getByRole('button',{name:'Summarize a paragraph'}).tap();
  await waitText(mobile, '#assist-output', 'LOCAL EXCERPT');
  await mobile.getByRole('button',{name:'Reading note'}).tap();
  assert.equal(await mobile.evaluate(() => document.activeElement.id), 'companion-title');
  await mobile.close();
  console.log('PASS 6: mobile-width layout, tapped sample action, and accessible result jump');

  ai = await start(apiKey);
  await page.goto(ai.origin); await waitReady(page);
  await page.waitForFunction(() => !document.querySelector('#gemini-toggle').disabled);
  await page.getByRole('button',{name:'Look up “canopy”'}).click();
  await waitText(page, '#assist-output', 'SAMPLE NOTE');
  assert.equal(providerCalls.length, 0);
  await page.getByRole('switch').check();
  assert.equal(providerCalls.length, 0);
  blocked = gate();
  await page.getByRole('button',{name:'Look up “canopy”'}).click();
  await waitText(page, '#assist-output', 'Looking up meaning');
  release(); blocked = null;
  await waitText(page, '#assist-output', 'Mock: the upper leafy layer');
  assert.deepEqual(providerCalls[0], {text:'canopy', context:'On a hot afternoon, the canopy of a mature street tree can make the sidewalk feel noticeably cooler.'});
  await page.getByRole('button',{name:'Summarize a paragraph'}).click();
  await waitText(page, '#assist-output', 'Mock: street trees');
  assert.deepEqual(Object.keys(providerCalls[1]), ['text']);
  assert.ok(providerCalls[1].text.endsWith('evaporates from their leaves.'));
  const posts = events.filter(event => event.method === 'POST');
  assert.ok(posts.every(event => event.url === `${ai.origin}/api/assist` && !event.payload.includes(apiKey)));
  console.log('PASS 7: configured browser stays local until opt-in; loading, word/context and passage requests, and mock provider responses');

  mockReply = 'quota';
  await page.getByRole('button',{name:'Summarize a paragraph'}).click();
  await waitText(page, '#assist-output', 'Gemini quota');
  await page.getByRole('button',{name:'Use local note'}).click();
  await waitText(page, '#assist-output', 'LOCAL EXCERPT');
  const sent = providerCalls.length;
  await page.getByRole('switch').uncheck();
  await page.getByRole('button',{name:'Look up “canopy”'}).click();
  await waitText(page, '#assist-output', 'SAMPLE NOTE');
  assert.equal(providerCalls.length, sent);
  assert.ok(!events.some(event => new URL(event.url).hostname === 'generativelanguage.googleapis.com'));
  assert.ok((await readFile(sampleFile)).subarray(0, 5).equals(Buffer.from('%PDF-')));
  assert.deepEqual(problems, []);
  console.log('PASS 8: quota error, explicit local fallback, opt-out, and no unexpected browser errors');
} finally {
  if (blocked) release();
  await browser?.close();
  await stop(local.server);
  if (ai) await stop(ai.server);
}
