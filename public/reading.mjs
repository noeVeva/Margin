export const LIMITS = Object.freeze({ word: 80, context: 420, passage: 3000 });
const sentenceSegmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'sentence' }) : null;
const singleWord = /^[\p{L}\p{M}][\p{L}\p{M}\p{N}]*(?:['’\p{Pd}][\p{L}\p{M}\p{N}]+)*$/u;
const count = s => [...s].length;
export const clean = s => s.replace(/\s+/gu, ' ').trim();

export function classifySelection(raw) {
  const text = clean(raw);
  if (!text) return null;
  const candidate = text.replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, '');
  if (!/[\p{L}\p{N}]/u.test(text)) return null;
  if (count(candidate) <= LIMITS.word && singleWord.test(candidate)) return { kind: 'word', text: candidate };
  return { kind: 'summary', text, tooLong: count(text) > LIMITS.passage };
}

// Keep the character offsets of PDF.js items, including repeated words. A regular
// line break is not a sentence boundary; a large vertical gap signals a paragraph.
export function indexPage(items) {
  let text = '', previous, breakLine = false;
  const offsets = [];
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    if (item.str !== '') {
      if (breakLine && previous && !/\s$/u.test(text)) {
        const from = previous.transform, to = item.transform;
        const vertical = from && to ? Math.abs(from[5] - to[5]) : 0;
        text += vertical > Math.max(previous.height || 0, item.height || 0, 8) * 1.68 ? '\n\n' : '\n';
      }
      offsets.push(text.length);
      text += item.str;
      if (item.str.trim()) previous = item;
      breakLine = item.hasEOL;
    } else {
      offsets.push(text.length);
      breakLine ||= item.hasEOL;
    }
  }
  return { text, offsets };
}

function sentences(text) {
  if (sentenceSegmenter) return [...sentenceSegmenter.segment(text)].map(({ index, segment }) => ({ index, segment }));
  return [...text.matchAll(/[^.!?]+(?:[.!?]+|$)|[.!?]+/gu)].map(({ index, 0: segment }) => ({ index, segment }));
}

export function nearbySentence(text, start, end) {
  if (start < 0 || end > text.length || start >= end) return '';
  const priorBreak = text.lastIndexOf('\n\n', start - 1);
  const begin = priorBreak < 0 ? 0 : priorBreak + 2;
  const nextBreak = text.indexOf('\n\n', end);
  const last = nextBreak < 0 ? text.length : nextBreak;
  // Keep parsing bounded on unusually long unbroken blocks of PDF text.
  const base = Math.max(begin, start - 840);
  const block = text.slice(base, Math.min(last, end + 840)).replace(/\n/g, ' ');
  const startInBlock = start - base, endInBlock = end - base;
  const match = sentences(block).find(({ index, segment }) => {
    const first = index + segment.length - segment.trimStart().length;
    return startInBlock >= first && endInBlock <= index + segment.length;
  });
  const excerpt = match?.segment ?? block;
  if (count(clean(excerpt)) <= LIMITS.context) return clean(excerpt);
  // Center a bounded excerpt near the actual selected occurrence, not a match by spelling.
  const left = [...block.slice(0, startInBlock)], selected = [...block.slice(startInBlock, endInBlock)];
  const right = [...block.slice(endInBlock)];
  const outside = Math.max(0, LIMITS.context - selected.length);
  let l = Math.min(left.length, Math.floor(outside / 2));
  const r = Math.min(right.length, outside - l);
  l = Math.min(left.length, outside - r);
  return clean(left.slice(left.length - l).join('') + selected.join('') + right.slice(0, r).join(''));
}

const stop = new Set('a about after all also an and are as at be been being but by can could for from had has have he her here his how i if in is it its may more no not of on one or our she so some such than that the their them then there these they this those to up was we were what when where which who will with would you your'.split(' '));
const keywords = s => (s.toLowerCase().match(/[\p{L}\p{M}]{3,}/gu) ?? []).filter(word => !stop.has(word));

/** Local extractive fallback. It selects existing sentences and never invents text. */
export function localSummary(input) {
  const source = clean(input);
  const all = sentences(source).map(({segment}, i) => ({text: segment.trim(), i})).filter(({text}) => text);
  if (!all.length) return '';
  const stats = new Map();
  for (const word of keywords(source)) stats.set(word, (stats.get(word) ?? 0) + 1);
  const ranked = all.map(item => {
    const words = [...new Set(keywords(item.text))];
    const relevance = words.reduce((sum, word) => sum + Math.log2(1 + stats.get(word)), 0);
    return { ...item, score: relevance / Math.sqrt(Math.max(words.length, 1)) + 0.6 / (1 + item.i) };
  }).sort((a, b) => b.score - a.score || a.i - b.i);
  const goal = all.length >= 4 && count(source) >= 220 ? 2 : 1;
  const chosen = [];
  let budget = Math.min(420, Math.floor(count(source) * .66));
  for (const item of ranked) {
    const n = count(item.text);
    if (chosen.length >= goal) break;
    if (n <= budget) { chosen.push(item); budget -= n + 1; }
  }
  if (!chosen.length) {
    const best = ranked[0].text;
    if (count(best) <= 420) return best;
    const prefix = [...best].slice(0, 417).join('');
    const boundary = prefix.lastIndexOf(' ');
    return `${boundary < prefix.length / 2 ? prefix : prefix.slice(0, boundary)}…`;
  }
  return chosen.sort((a, b) => a.i - b.i).map(({text}) => text).join(' ');
}
