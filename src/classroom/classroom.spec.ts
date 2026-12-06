import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { parseDoc } from '../lessons/doc.schema';
import { projectPage } from '../lessons/player';
import { generateJoinCode, JOIN_CODE_LEN, normalizeHelpLink, normalizeJoinCode } from './access';
import { BOARD_LIMITS, parseStrokes } from './board';

test("qo'shilish kodi: 6 belgi, chalkash belgilarsiz", () => {
  for (let i = 0; i < 500; i++) {
    const c = generateJoinCode(randomBytes);
    assert.equal(c.length, JOIN_CODE_LEN);
    assert.match(c, /^[A-HJKMNP-Z2-9]{6}$/);
    assert.doesNotMatch(c, /[01OIL]/);
  }
});

test("kodni normallashtirish: kichik harf, bo'shliq va chiziq", () => {
  assert.equal(normalizeJoinCode(' hbd-99f '), 'HBD99F');
  assert.equal(normalizeJoinCode('k7 mp 2q'), 'K7MP2Q');
});

test('onlayn guruh havolasi: faqat https', () => {
  assert.equal(normalizeHelpLink(''), '');
  assert.equal(normalizeHelpLink('  '), '');
  assert.equal(normalizeHelpLink('https://t.me/group'), 'https://t.me/group');
  assert.equal(normalizeHelpLink('http://t.me/group'), null);
  assert.equal(normalizeHelpLink('javascript:alert(1)'), null);
  assert.equal(normalizeHelpLink('data:text/html,hi'), null);
  assert.equal(normalizeHelpLink('https://user:pass@evil.example/'), null);
  assert.equal(normalizeHelpLink('t.me/group'), null);
  assert.equal(normalizeHelpLink(`https://x.example/${'a'.repeat(300)}`), null);
});

test('doska: yaroqli chiziqlar qabul qilinadi va yaxlitlanadi', () => {
  const r = parseStrokes([{ tool: 'pen', color: '#ff4a22', width: 4, points: [10.123, 20.987, 30, 40] }]);
  assert.ok(r.ok);
  assert.deepEqual(r.ok && r.strokes[0].points, [10.1, 21, 30, 40]);
  assert.ok(parseStrokes([]).ok, "bo'sh ro'yxat — yozuvni o'chirish");
});

test("doska: noto'g'ri chiziqlar rad etiladi", () => {
  const bad = [
    [{ tool: 'laser', color: '#000000', width: 4, points: [0, 0] }],
    [{ tool: 'pen', color: 'red', width: 4, points: [0, 0] }],
    [{ tool: 'pen', color: '#000000', width: 0, points: [0, 0] }],
    [{ tool: 'pen', color: '#000000', width: 4, points: [0, 0, 1] }],
    [{ tool: 'pen', color: '#000000', width: 4, points: [0, Number.POSITIVE_INFINITY] }],
    [{ tool: 'pen', color: '#000000', width: 4, points: [0, 99999] }],
    'not-an-array',
  ];
  for (const b of bad) assert.equal(parseStrokes(b).ok, false, JSON.stringify(b));
  const tooMany = Array.from({ length: BOARD_LIMITS.strokes + 1 }, () => ({ tool: 'pen', color: '#000000', width: 4, points: [0, 0] }));
  assert.equal(parseStrokes(tooMany).ok, false);
  const huge = Array.from({ length: 20 }, () => ({ tool: 'pen', color: '#000000', width: 4, points: Array.from({ length: BOARD_LIMITS.points }, (_, i) => i % 900) }));
  assert.equal(parseStrokes(huge).ok, false, 'jami nuqtalar chegarasi');
});

test("ustoz eslatmasi: hujjatda saqlanadi, o'quvchi ko'rinishida YO'Q", () => {
  const r = parseDoc({
    schemaVersion: 1,
    pages: [{ id: 'p1', notes: 'Faqat ustozga', blocks: [{ id: 't1', type: 'text', text: 'Salom', x: 0, y: 0, w: 100, h: 100 }] }],
  });
  assert.ok(r.ok);
  assert.equal(r.ok && r.doc.pages[0].notes, 'Faqat ustozga');
  const projected = projectPage(r.ok ? r.doc.pages[0] : (null as never));
  assert.equal('notes' in projected, false);
  assert.doesNotMatch(JSON.stringify(projected), /Faqat ustozga/);
});

test("eski hujjat (notes'siz) ham o'qiladi: notes = ''", () => {
  const r = parseDoc({ schemaVersion: 1, pages: [{ id: 'p1', blocks: [] }] });
  assert.ok(r.ok);
  assert.equal(r.ok && r.doc.pages[0].notes, '');
});

test('ustoz eslatmasi uzunligi chegaralangan', () => {
  const r = parseDoc({ schemaVersion: 1, pages: [{ id: 'p1', notes: 'x'.repeat(2001), blocks: [] }] });
  assert.equal(r.ok, false);
});
