// node scripts/test-tesseract-merge.js — putting Tesseract's two readings of a page together (pure: runs no OCR).
// The shapes below are what it really gave on Yashoda's bills (2026-11-23).
const { parseTsv, mergeReads } = require('../src/ocr/tesseract');
const { check, done } = require('./lib/check');

const word = (t, x, y, w, h = 31, line = 1) => ({ t, x, y, w, h, line });
const texts = (words) => words.slice().sort((a, b) => a.x - b.x).map((w) => w.t);

const tsv = [
  'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
  '1\t1\t0\t0\t0\t0\t0\t0\t100\t100\t-1\t',
  '5\t1\t1\t1\t1\t1\t1654\t668\t90\t27\t0\t423A',
  '5\t1\t1\t1\t1\t2\t1760\t668\t115\t27\t0\t/NIMS',
  '5\t1\t1\t1\t2\t1\t2205\t700\t140\t27\t96\t225.00',
].join('\n');
check('a correct code scored 0 by Tesseract is kept', parseTsv(tsv).map((w) => w.t), ['423A', '/NIMS', '225.00']);
check('words keep their line', parseTsv(tsv).map((w) => w.line), [1, 1, 2]);

// A number the sparse reading split at its lost decimal point.
const split = [word('13,500', 1940, 1139, 177), word('00', 2159, 1139, 51)];
const joined = mergeReads(split, [word('13,500.00', 1940, 1139, 270, 37)]);
check('amount split at its point: one word again', texts(joined), ['13,500.00']);
check('… in the place of its pieces', [joined[0].x, joined[0].y, joined[0].w], [1940, 1139, 270]);
const stretched = mergeReads(split, [word('13,500.00', 1500, 1090, 720, 90)]);
check('… also when the block reading\'s box is stretched by a ruled line', [texts(stretched), stretched[0].x, stretched[0].y], [['13,500.00'], 1940, 1139]);
check('different digits in the block reading: left as read', texts(mergeReads(split, [word('13,600.00', 1940, 1139, 270, 37)])), ['13,500', '00']);
check('no block reading: left as read', texts(mergeReads(split, [])), ['13,500', '00']);

// The count and the X the sparse reading lost.
const row = [word('Time(s)', 1045, 1961, 169, 38), word('75.00', 1298, 1965, 118, 27)];
check('count and X come back around the unit', texts(mergeReads(row, [word('1', 1000, 1965, 20, 27), word('X', 1245, 1965, 25, 27)])), ['1', 'Time(s)', 'X', '75.00']);
check('a stray digit away from any unit is not added', texts(mergeReads(row, [word('7', 400, 1965, 20, 27)])), ['Time(s)', '75.00']);
check('a digit on another row is not added', texts(mergeReads(row, [word('1', 1000, 2100, 20, 27)])), ['Time(s)', '75.00']);

// Everything else in the block reading stays out: it garbles wrapped rows and misreads codes.
const code = [word('415A', 1654, 700, 90), word('/NIMS', 1760, 700, 115)];
check('the block reading\'s misread code does not replace the right one', texts(mergeReads(code, [word('4153', 1654, 700, 90)])), ['415A', '/NIMS']);
check('its garbled words are not added', texts(mergeReads(code, [word('imo', 200, 700, 60), word('mzcmouress,', 280, 700, 200)])), ['415A', '/NIMS']);

done('tesseract-merge');
