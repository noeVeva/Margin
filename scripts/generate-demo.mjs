import { writeFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

// An original, selectable two-page sample. No external images or fonts.
const pdf = await PDFDocument.create({ updateMetadata: false });
pdf.setTitle('The Quiet Work of City Trees');
pdf.setAuthor('Margin · Field Notes');
pdf.setCreationDate(new Date('2026-01-01T00:00:00Z'));
const [serif, italic, sans, bold] = await Promise.all([
  StandardFonts.TimesRoman, StandardFonts.TimesRomanItalic, StandardFonts.Helvetica, StandardFonts.HelveticaBold,
].map(font => pdf.embedFont(font)));
const ink = rgb(.09, .22, .16), muted = rgb(.28, .38, .31);
const accent = rgb(.23, .38, .28), line = rgb(.77, .82, .74), soft = rgb(.93, .95, .90);
const W = 590, H = 760;

function frame(n) {
  const page = pdf.addPage([W, H]);
  const text = (str, x, y, size, font = serif, color = ink) => page.drawText(str, {x, y: H - y, size, font, color});
  const rule = (x, y, end = 535) => page.drawLine({start: { x, y: H - y }, end: { x: end, y: H - y }, color: line, thickness: .7});
  text('M A R G I N   /   F I E L D   N O T E S', 49, 57, 9, bold, accent);
  text('ISSUE NO. 01', 479, 57, 8, sans, muted);
  rule(49, 73, 541);
  const footer = () => {
    rule(49, 708, 541);
    text('THE FIELD NOTES SERIES', 49, 730, 8, bold, muted);
    text(`THE CITY EDITION      /      0${n}`, 429, 730, 8, sans, muted);
  };
  const lines = (items, at, x = 49) => items.forEach((value, i) => text(value, x, at + i * 22, 14));
  return {page, text, rule, lines, footer};
}

const first = frame(1);
first.text('U R B A N   E C O L O G Y', 49, 123, 9, bold, accent);
// An abstract leaf print set into the title area.
first.page.drawCircle({x: 463, y: H - 197, size: 69, color: soft});
first.page.drawSvgPath('M 51 128 C 57 97 64 55 97 16 M 62 88 C 34 82 18 62 11 42 C 38 39 61 50 70 70 M 76 58 C 72 42 78 21 103 6 C 111 31 99 51 76 58 M 57 107 C 79 105 100 93 112 70 C 89 68 68 83 62 90 M 64 89 C 53 68 37 56 16 46 M 61 105 C 76 94 91 85 107 75', {
  x: 403, y: H - 130, scale: 1.02, borderWidth: 1.1, borderColor: accent,
});
first.text('The Quiet Work', 47, 185, 43);
first.text('of City Trees', 48, 233, 47, italic);
first.text('A short field note on shade, water, and the life above our streets.', 50, 273, 13, italic, muted);
first.rule(49, 302, 541);
first.text('01   /   A DIFFERENT KIND OF INFRASTRUCTURE', 49, 342, 9, bold, accent);
first.lines([
  'On a hot afternoon, the canopy of a mature street tree can make',
  'the sidewalk feel noticeably cooler. Its layers of leaves soften',
  'the sunlight, shading both pedestrians and the pavement below.',
  'Trees also cool the air as water evaporates from their leaves.',
], 377);
first.lines([
  'The benefits are not shared evenly. Some streets have broad,',
  'connected crowns, while others offer little shelter from the sun.',
  'Where trees are scarce, planting matters, but so does caring',
  'for the ones that already stand.',
], 487);
first.page.drawRectangle({ x: 49, y: H - 654, width: 492, height: 59, color: soft });
first.text('A NOTE TO THE READER', 64, 616, 8, bold, accent);
first.text('A tree is not street furniture. It is the street, slowly becoming habitat.', 64, 637, 13, italic);
first.footer();

const second = frame(2);
second.text('T H E   C I T Y   E D I T I O N', 49, 126, 9, bold, accent);
second.text('After the rain', 47, 191, 47);
second.text('What a street tree does when the weather turns.', 50, 231, 15, italic, muted);
second.rule(49, 265, 541);
second.text('02   /   SLOWING THE WATER', 49, 312, 9, bold, accent);
second.lines([
  'During a storm, leaves and branches intercept some of the rain',
  'before it hits the ground. Some of that water evaporates and',
  'some arrives at the soil later, after the heaviest rain has passed.',
  'Soil around roots can absorb water that pavement would shed.',
], 348);
second.lines([
  'Trees cannot prevent flooding on their own. They do their best',
  'work as part of a street designed to hold and slow water, with',
  'room for roots, permeable surfaces, and enough soil to stay alive',
  'between storms.',
], 458);
second.footer();

await writeFile(new URL('../public/field-notes.pdf', import.meta.url), await pdf.save());
