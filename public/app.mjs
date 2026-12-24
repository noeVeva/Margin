import { AnnotationMode, getDocument, GlobalWorkerOptions, TextLayer } from '/vendor/pdfjs/pdf.mjs';
import { classifySelection, indexPage, LIMITS, localSummary, nearbySentence } from './reading.mjs';

const $ = id => document.getElementById(id);
const viewer = $('viewer'), holder = $('sheet-holder'), viewerState = $('viewer-state');
const assist = $('assist-output'), toggle = $('gemini-toggle'), fileInput = $('pdf-input');
const empty = assist.firstElementChild.cloneNode(true);
const mobile = matchMedia('(max-width: 760px)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const SAMPLE_NAME = 'The Quiet Work of City Trees.pdf';
const SAMPLE_SENTENCE = 'On a hot afternoon, the canopy of a mature street tree can make the sidewalk feel noticeably cooler.';
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const options = {
  cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true,
  standardFontDataUrl: '/vendor/pdfjs/standard_fonts/', wasmUrl: '/vendor/pdfjs/wasm/',
  iccUrl: '/vendor/pdfjs/iccs/', isEvalSupported: false, enableXfa: false, maxImageSize: 32000000,
};
GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.mjs';

let doc = null, documentTask, canvasTask, layerTask, activeLayer;
let documentRun = 0, inputRun = 0, pageRun = 0, pageNumber = 1, isSample = true;
let zoom = null, displayScale = 1, lastWidth = viewer.clientWidth;
let request, selectionTimer, resizeTimer, dragging = 0, mouseSelecting = false, lastSelectionKey = '';
let aiAvailable = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  svg.classList.add('icon'); svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#i-${name}`); svg.append(use);
  return svg;
}
function button(text, callback) {
  const b = element('button', text, 'button secondary');
  b.type = 'button'; b.addEventListener('click', callback);
  return b;
}
function setViewerState(text, busy = false) {
  viewer.setAttribute('aria-busy', String(busy));
  viewerState.hidden = !text;
  viewerState.replaceChildren();
  if (busy) viewerState.append(element('span', undefined, 'spinner'));
  if (text) viewerState.append(document.createTextNode(text));
}
function note(text = '') {
  $('reader-message').textContent = text;
  $('reader-message').hidden = !text;
}
function updateControls() {
  $('prev').disabled = !doc || pageNumber <= 1;
  $('next').disabled = !doc || pageNumber >= doc.numPages;
  $('page-label').textContent = doc ? `${pageNumber} / ${doc.numPages}` : '— / —';
  $('zoom-in').disabled = !doc || displayScale >= 2.4;
  $('zoom-out').disabled = !doc || displayScale <= .25;
  $('zoom-fit').disabled = !doc;
  const automatic = zoom === null || zoom === 'fit';
  $('zoom-fit').setAttribute('aria-pressed', String(zoom === 'fit' || (automatic && !isSample)));
  $('zoom-label').textContent = `${Math.round(displayScale * 100)}%`;
  const demoReady = isSample && !!activeLayer;
  $('demo-word').disabled = !demoReady;
  $('demo-passage').disabled = !demoReady;
}
function updateMode() {
  toggle.disabled = !aiAvailable;
  $('mode').textContent = toggle.checked ? 'GEMINI ON' : 'LOCAL MODE';
  $('mode').dataset.active = String(toggle.checked);
  $('ai-note').textContent = toggle.checked
    ? 'New selections and nearby word context go to Google. Turn off for sensitive text.'
    : aiAvailable ? 'Turn on Gemini for contextual lookups and AI summaries. Only excerpts are sent.'
      : 'Gemini is not configured. Try the sample word or a local excerpt summary.';
}
function cancelAssist() {
  clearTimeout(selectionTimer);
  request?.abort(); request = null;
}
function resetAssist() {
  cancelAssist();
  lastSelectionKey = '';
  assist.replaceChildren(empty.cloneNode(true));
  $('mobile-result').hidden = true;
}
function clearPageSelection() {
  const selection = window.getSelection();
  if (holder.contains(selection?.anchorNode) || holder.contains(selection?.focusNode)) selection.removeAllRanges();
}
function clearRender() {
  ++pageRun;
  clearTimeout(selectionTimer);
  clearPageSelection();
  canvasTask?.cancel(); canvasTask = null;
  layerTask?.cancel(); layerTask = null;
  activeLayer = null;
  holder.replaceChildren();
}

async function openDocument(data, filename, sample) {
  const run = ++documentRun;
  clearRender(); resetAssist();
  const older = documentTask;
  documentTask = null; doc = null;
  pageNumber = 1; zoom = null; displayScale = 1; isSample = sample;
  viewer.scrollTo(0, 0);
  $('file-name').textContent = filename;
  $('file-name').title = filename;
  $('file-badge').textContent = sample ? 'SAMPLE' : 'LOCAL PDF';
  $('sample-open').hidden = sample;
  $('demo-tools').hidden = !sample;
  $('file-meta').textContent = sample ? 'Sample document' : 'From this device';
  updateControls(); note(); setViewerState('Opening PDF…', true);
  try {
    await older?.destroy().catch(() => {});
    if (run !== documentRun) return;
    const source = sample ? { url: '/field-notes.pdf', disableRange: true } : { data };
    const task = getDocument({ ...source, ...options });
    documentTask = task;
    const opened = await task.promise;
    if (run !== documentRun) return;
    doc = opened;
    const count = doc.numPages;
    $('file-meta').textContent = `${count} ${count === 1 ? 'page' : 'pages'} · ${sample ? 'Sample document' : 'Opened on this device'}`;
    updateControls();
    await renderPage();
  } catch (error) {
    if (run !== documentRun) return;
    doc = null; documentTask?.destroy().catch(() => {}); documentTask = null;
    updateControls();
    const message = error?.name === 'PasswordException'
      ? 'This PDF requires a password. Open an unlocked copy.'
      : 'Could not open this PDF. It may be damaged or unsupported.';
    setViewerState(message);
  }
}
function openSample() { ++inputRun; void openDocument(undefined, SAMPLE_NAME, true); }

async function chooseFile(file) {
  if (!file) return;
  const run = ++inputRun;
  if (!file.size || file.size > MAX_FILE_BYTES) {
    note(file.size ? 'This PDF exceeds the 50 MB limit.' : 'This file is empty. Choose a PDF.');
    return;
  }
  try {
    const header = await file.slice(0, 1024).text();
    if (run !== inputRun) return;
    if (!header.includes('%PDF-')) {
      note('That file does not look like a PDF. Choose a .pdf document.');
      return;
    }
    const data = new Uint8Array(await file.arrayBuffer());
    if (run === inputRun) void openDocument(data, file.name, false);
  } catch {
    if (run === inputRun) note('Could not read this file. Try opening it again.');
  }
}
function pageScale(viewport) {
  const gutter = Number.parseFloat(getComputedStyle(viewer).getPropertyValue('--page-gutter')) || 24;
  const widthFit = Math.max(.001, (viewer.clientWidth - gutter * 2) / viewport.width);
  if (zoom === 'fit' || (zoom === null && !isSample)) return widthFit;
  return zoom ?? Math.min(1.18, widthFit);
}
async function renderPage({ keepScroll = false } = {}) {
  if (!doc) return;
  const current = doc, target = pageNumber;
  const relativeTop = holder.offsetHeight ? viewer.scrollTop / holder.offsetHeight : 0;
  clearRender();
  lastSelectionKey = '';
  const run = pageRun;
  setViewerState('Rendering page…', true);
  note(); updateControls();
  try {
    const page = await current.getPage(target);
    if (run !== pageRun) return;
    const raw = page.getViewport({ scale: 1 });
    if (raw.width <= 0 || raw.height <= 0) throw new Error('Invalid page dimensions');
    displayScale = pageScale(raw);
    let viewport = page.getViewport({ scale: displayScale });
    // Cap extreme PDF page dimensions and the canvas backing store independently.
    const maxEdge = Math.max(viewport.width, viewport.height);
    if (maxEdge > 8192) {
      displayScale *= 8192 / maxEdge;
      viewport = page.getViewport({ scale: displayScale });
    }
    updateControls();
    const ratio = Math.min(devicePixelRatio || 1, 2, 8192 / Math.max(viewport.width, viewport.height), Math.sqrt(12000000 / (viewport.width * viewport.height)));
    const sheet = element('div', undefined, 'pdf-sheet');
    const canvas = element('canvas');
    const layer = element('div', undefined, 'textLayer');
    canvas.setAttribute('aria-hidden', 'true');
    const { width, height } = viewport;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw new Error('Invalid viewport dimensions');
    sheet.style.width = canvas.style.width = `${width}px`;
    sheet.style.height = canvas.style.height = `${height}px`;
    sheet.style.setProperty('--total-scale-factor', displayScale * page.userUnit);
    canvas.width = Math.max(1, Math.floor(width * ratio));
    canvas.height = Math.max(1, Math.floor(height * ratio));
    const canvasContext = canvas.getContext('2d', { alpha: false });
    const painter = page.render({ canvas, canvasContext, viewport, annotationMode: AnnotationMode.DISABLE,
      transform: [canvas.width / width, 0, 0, canvas.height / height, 0, 0] });
    canvasTask = painter;
    await painter.promise;
    if (run !== pageRun) return;
    canvasTask = null;
    sheet.append(canvas, layer); holder.append(sheet);
    setViewerState('');
    viewer.scrollTo(0, keepScroll ? relativeTop * holder.offsetHeight : 0);
    try {
      const content = await page.getTextContent();
      if (run !== pageRun) return;
      const textLayer = new TextLayer({ textContentSource: content, container: layer, viewport });
      layerTask = textLayer;
      await textLayer.render();
      if (run !== pageRun) return;
      layerTask = null;
      const model = indexPage(content.items);
      const offsets = new WeakMap();
      textLayer.textDivs.forEach((span, i) => {
        if (span.firstChild) offsets.set(span.firstChild, model.offsets[i]);
      });
      if (/[\p{L}\p{N}]/u.test(model.text)) activeLayer = { node: layer, text: model.text, offsets };
      else note('No selectable text on this page. Scanned pages can be viewed, but OCR is not included.');
      updateControls();
    } catch {
      if (run === pageRun) note('The page is visible, but its text layer could not be read.');
    }
  } catch {
    if (run === pageRun) setViewerState('This page could not be displayed. Try another page or PDF.');
  }
}
function movePage(delta) {
  const target = pageNumber + delta;
  if (!doc || target < 1 || target > doc.numPages) return;
  pageNumber = target; resetAssist(); void renderPage();
}
function changeZoom(delta) {
  if (!doc) return;
  if (delta === 0) zoom = 'fit';
  else {
    const min = Math.min(.25, displayScale), max = Math.max(2.4, displayScale);
    zoom = Math.min(max, Math.max(min, Math.round((displayScale + delta) * 100) / 100));
  }
  void renderPage({ keepScroll: true });
}

function showResult(title, label, warning = false) {
  const card = element('div', undefined, warning ? 'result result-warning' : 'result');
  const kicker = element('div', undefined, 'result-kicker');
  kicker.append(icon('spark'), document.createTextNode(label));
  card.append(kicker, element('h3', title)); assist.replaceChildren(card);
  $('mobile-result').hidden = false;
  return card;
}
function showDefinition(result, source, text, context) {
  const card = showResult(text, source);
  card.append(element('p', result.definition));
  if (result.synonyms.length) {
    card.append(element('strong', 'Synonyms', 'detail'));
    const list = element('ul', undefined, 'synonym-list');
    result.synonyms.forEach(synonym => list.append(element('li', synonym)));
    card.append(list);
  } else card.append(element('p', 'No close synonyms were returned.', 'detail'));
  if (context) card.append(element('p', context, 'selected-quote'));
}
function showLocal(selection) {
  if (selection.kind === 'summary') {
    const card = showResult('Quick summary', 'LOCAL EXCERPT · NO AI');
    const summary = localSummary(selection.text);
    card.append(element('p', summary), element('p', summary === selection.text
      ? 'This selection was already short. Highlight a longer passage to extract a shorter excerpt.'
      : 'Selected from your highlight, not rewritten by AI.', 'detail'));
  } else if (isSample && selection.text.toLowerCase() === 'canopy') {
    showDefinition({ definition: 'The leafy upper part of a tree. Here, it refers to the leaves and branches that shade the sidewalk.',
      synonyms: ['crown', 'treetop', 'leaf cover'] }, 'SAMPLE NOTE · NO AI', selection.text, selection.context);
  } else {
    const card = showResult(selection.text, 'WORD LOOKUP UNAVAILABLE');
    card.append(element('p', aiAvailable
      ? 'Turn on Gemini below, then select the word again for its meaning and synonyms.'
      : 'Contextual word lookup needs a Gemini API key. The sample “canopy” note is available without it.'));
    if (selection.context) card.append(element('p', selection.context, 'selected-quote'));
  }
}
async function runAssist(selection, { forceLocal = false } = {}) {
  cancelAssist();
  if (selection.tooLong) {
    showResult('Select a shorter passage', 'SELECTION TOO LONG', true)
      .append(element('p', `Highlight up to ${LIMITS.passage.toLocaleString('en')} characters at a time.`));
    return;
  }
  if (!toggle.checked || forceLocal) { showLocal(selection); return; }
  const controller = new AbortController(); request = controller;
  const isWord = selection.kind === 'word';
  const card = showResult(isWord ? selection.text : 'Quick summary', 'GEMINI');
  const row = element('div', undefined, 'loading-row');
  row.append(element('span', undefined, 'spinner'), document.createTextNode(isWord ? 'Looking up meaning…' : 'Summarizing your selection…'));
  card.append(row);
  try {
    const { kind, text, context } = selection;
    const response = await fetch('/api/assist', { method: 'POST', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, text, ...(isWord && context ? {context} : {}) }) });
    const result = await response.json().catch(() => null);
    if (controller.signal.aborted || request !== controller) return;
    if (!response.ok || !result) throw new Error(typeof result?.error === 'string' ? result.error : 'Could not reach Gemini. Check the server and try again.');
    if (isWord) showDefinition(result, 'CONTEXTUAL MEANING · GEMINI', text, context);
    else showResult('Quick summary', 'AI SUMMARY · GEMINI').append(element('p', result.summary));
  } catch (error) {
    if (controller.signal.aborted || request !== controller) return;
    const warning = showResult('Could not get a reading note', 'GEMINI UNAVAILABLE', true);
    warning.append(element('p', error instanceof TypeError ? 'Connection interrupted. Check your network and try again.' : error.message));
    const actions = element('div', undefined, 'result-actions');
    actions.append(button('Try again', () => void runAssist(selection)));
    if (!isWord || (isSample && selection.text.toLowerCase() === 'canopy')) actions.append(button('Use local note', () => void runAssist(selection, { forceLocal: true })));
    warning.append(actions);
  } finally {
    if (request === controller) request = null;
  }
}

function processSelection() {
  const info = activeLayer;
  const selection = window.getSelection();
  if (!info || !selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!info.node.contains(range.startContainer) || !info.node.contains(range.endContainer)) return;
  const hasExactOffsets = info.offsets.has(range.startContainer) && info.offsets.has(range.endContainer);
  const start = (info.offsets.get(range.startContainer) ?? 0) + range.startOffset;
  const end = (info.offsets.get(range.endContainer) ?? 0) + range.endOffset;
  const raw = hasExactOffsets ? info.text.slice(start, end) : selection.toString();
  const result = classifySelection(raw);
  if (!result) return;
  const key = `${pageNumber}|${start}|${end}|${raw}`;
  if (key === lastSelectionKey) return;
  lastSelectionKey = key;
  if (result.kind === 'word' && hasExactOffsets) {
    const index = raw.indexOf(result.text);
    const from = start + Math.max(0, index);
    result.context = nearbySentence(info.text, from, from + result.text.length);
  }
  void runAssist(result);
}
function scheduleSelection(delay) {
  clearTimeout(selectionTimer);
  selectionTimer = setTimeout(processSelection, delay);
}

async function demo(word) {
  if (!isSample || !activeLayer) return;
  if (pageNumber !== 1) {
    pageNumber = 1; resetAssist(); await renderPage();
  }
  if (!isSample || pageNumber !== 1 || !activeLayer) return;
  const spans = [...activeLayer.node.querySelectorAll('span')].filter(span => span.firstChild?.nodeType === Node.TEXT_NODE);
  const first = spans.findIndex(span => span.textContent.includes('On a hot afternoon'));
  const last = first < 0 ? -1 : spans.findIndex((span, i) => i >= first && span.textContent.includes('evaporates from their leaves.'));
  clearTimeout(selectionTimer);
  if (first >= 0 && (word || last >= 0)) {
    const range = new Range();
    const initial = spans[first].firstChild;
    if (word) {
      const at = initial.data.indexOf('canopy');
      if (at >= 0) { range.setStart(initial, at); range.setEnd(initial, at + 6); }
    } else {
      const final = spans[last].firstChild;
      range.setStart(initial, initial.data.indexOf('On a hot afternoon'));
      range.setEnd(final, final.data.indexOf('evaporates from their leaves.') + 'evaporates from their leaves.'.length);
    }
    if (!range.collapsed) {
      const selection = window.getSelection();
      selection.removeAllRanges(); selection.addRange(range);
      const mark = range.getBoundingClientRect(), area = viewer.getBoundingClientRect();
      if (mark.bottom > area.bottom - 8 || mark.top < area.top + 8) viewer.scrollTop += mark.top - area.top - 42;
      lastSelectionKey = '';
      processSelection();
      return;
    }
  }
  const fallback = word ? { kind: 'word', text: 'canopy', context: SAMPLE_SENTENCE }
    : classifySelection(`${SAMPLE_SENTENCE} Its layers of leaves soften the sunlight, shading both pedestrians and the pavement below. Trees also cool the air as water evaporates from their leaves.`);
  void runAssist(fallback);
}

fileInput.addEventListener('change', () => { const file = fileInput.files[0]; fileInput.value = ''; void chooseFile(file); });
$('sample-open').addEventListener('click', openSample);
$('prev').addEventListener('click', () => movePage(-1)); $('next').addEventListener('click', () => movePage(1));
$('zoom-out').addEventListener('click', () => changeZoom(-.2)); $('zoom-in').addEventListener('click', () => changeZoom(.2));
$('zoom-fit').addEventListener('click', () => changeZoom(0));
$('demo-word').addEventListener('click', () => void demo(true)); $('demo-passage').addEventListener('click', () => void demo(false));
$('mobile-result').addEventListener('click', () => {
  $('reading-tools').scrollIntoView({ behavior: reducedMotion.matches ? 'instant' : 'smooth', block: 'start' });
  $('companion-title').focus({ preventScroll: true }); $('mobile-result').hidden = true;
});
for (const id of ['privacy-open', 'privacy-footer']) $(id).addEventListener('click', () => $('privacy-dialog').showModal());
$('privacy-close').addEventListener('click', () => $('privacy-dialog').close());
toggle.addEventListener('change', () => {
  // Changing modes is not a request to upload the current/previous selection.
  resetAssist(); clearPageSelection(); updateMode();
});
new ResizeObserver(() => {
  const width = viewer.clientWidth;
  if (Math.abs(lastWidth - width) < 2) return;
  lastWidth = width;
  clearTimeout(resizeTimer);
  if (doc && typeof zoom !== 'number') resizeTimer = setTimeout(() => {
    if (doc && typeof zoom !== 'number') void renderPage({ keepScroll: true });
  }, 120);
}).observe(viewer);
viewer.addEventListener('pointerdown', event => {
  if (event.pointerType === 'mouse' && event.button === 0 && activeLayer?.node.contains(event.target)) {
    mouseSelecting = true; clearTimeout(selectionTimer);
    lastSelectionKey = '';
  }
});
window.addEventListener('pointerup', () => {
  if (mouseSelecting) { mouseSelecting = false; scheduleSelection(50); }
});
window.addEventListener('pointercancel', () => { mouseSelecting = false; });
window.addEventListener('blur', () => { mouseSelecting = false; });
document.addEventListener('selectionchange', () => { if (!mouseSelecting) scheduleSelection(mobile.matches ? 450 : 250); });
const hasFiles = event => Array.from(event.dataTransfer?.types ?? []).includes('Files');
viewer.addEventListener('dragenter', event => {
  if (hasFiles(event)) { event.preventDefault(); dragging++; $('drop-overlay').hidden = false; }
});
viewer.addEventListener('dragover', event => {
  if (hasFiles(event)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }
});
viewer.addEventListener('dragleave', () => {
  dragging = Math.max(0, dragging - 1); if (!dragging) $('drop-overlay').hidden = true;
});
viewer.addEventListener('drop', event => {
  if (!hasFiles(event)) return;
  event.preventDefault(); dragging = 0; $('drop-overlay').hidden = true;
  if (event.dataTransfer.files.length !== 1) { note('Drop one PDF at a time.'); return; }
  void chooseFile(event.dataTransfer.files[0]);
});
// A file dropped elsewhere must not navigate away from the reader.
window.addEventListener('dragover', event => { if (hasFiles(event)) event.preventDefault(); });
window.addEventListener('drop', event => { if (hasFiles(event)) event.preventDefault(); });

updateMode();
fetch('/api/config', { cache: 'no-store' }).then(response => response.ok ? response.json() : null)
  .then(config => { aiAvailable = config?.aiAvailable === true; updateMode(); }).catch(() => {});
openSample();
