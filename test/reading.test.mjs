import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifySelection, indexPage, localSummary, nearbySentence } from '../public/reading.mjs';

test('recognizes punctuated, hyphenated, and accented words', () => {
  assert.deepEqual(classifySelection(' “canopy,” '), { kind:'word', text:'canopy' });
  assert.deepEqual(classifySelection('co-operate'), { kind:'word', text:'co-operate' });
  assert.deepEqual(classifySelection('éclair'), { kind:'word', text:'éclair' });
  assert.equal(classifySelection(' — '), null);
});

test('normalizes PDF line breaks and rejects over-budget passages', () => {
  assert.deepEqual(classifySelection('Trees\n cool streets.'), { kind:'summary', text:'Trees cool streets.', tooLong:false });
  assert.equal(classifySelection('Trees '.repeat(600)).tooLong, true);
});

test('indexes wrapped PDF lines and detects paragraph boundaries', () => {
  const item = (str, y, hasEOL) => ({str, hasEOL, height:12, transform:[12, 0, 0, 12, 30, y]});
  const model = indexPage([item('STREET TREES', 160, true), item('', 148, true), item('A canopy', 125, true), item('cools the pavement.', 110, true)]);
  assert.equal(model.text, 'STREET TREES\n\nA canopy\ncools the pavement.');
  assert.equal(model.offsets[2], 14);
  const start = model.offsets[2] + 2;
  assert.equal(nearbySentence(model.text, start, start + 6), 'A canopy cools the pavement.');
});

test('uses the selected occurrence, not the first spelling match', () => {
  const text = 'A river bank held the water. The bank offered a loan. Another sentence.';
  const second = text.lastIndexOf('bank');
  assert.equal(nearbySentence(text, second, second + 4), 'The bank offered a loan.');
});

test('nearby context stays within the budget with the word still present', () => {
  const text = '😀 '.repeat(900) + 'contextual' + ' more'.repeat(900);
  const start = text.indexOf('contextual');
  const nearby = nearbySentence(text, start, start + 10);
  assert.ok([...nearby].length <= 420);
  assert.ok(nearby.includes('contextual'));
});

test('local excerpts preserve source sentences and avoid length inflation', () => {
  const input = 'Trees cool the pavement. The shade from a mature tree makes a long summer walk more pleasant for everyone. Pavement gets warm quickly. A canopy also provides cover for birds and other animals.';
  const summary = localSummary(input);
  assert.ok(summary.length < input.length);
  for (const sentence of summary.match(/[^.!?]+[.!?]/g)) assert.ok(input.includes(sentence.trim()));
  assert.equal(localSummary('A short sentence.'), 'A short sentence.');
});
