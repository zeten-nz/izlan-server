/**
 * Reyting: sof qoidalar (har doim) + PostgreSQL integratsiyasi (RUN_DB_TESTS=1, faqat DEVELOPMENT bazasi).
 *   node --test dist/leaderboard/leaderboard.spec.js
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { PrismaService } from '../prisma/prisma.service';
import { competitionRanks, displayName, initialsOf, weekStartKey } from './leaderboard.rules';
import { LeaderboardService } from './leaderboard.service';

describe('reyting qoidalari', () => {
  test('hafta dushanbadan boshlanadi', () => {
    assert.equal(weekStartKey('2026-12-07'), '2026-12-07'); // dushanba
    assert.equal(weekStartKey('2026-12-06'), '2026-11-30'); // yakshanba → oldingi dushanba
    assert.equal(weekStartKey('2026-12-09'), '2026-12-07');
    assert.equal(weekStartKey('2027-01-02'), '2026-12-28'); // yil chegarasi
  });
  test('familiya faqat ruxsat bilan to‘liq', () => {
    assert.equal(displayName('Aziz', 'Karimov', false), 'Aziz K.');
    assert.equal(displayName('Aziz', 'Karimov', true), 'Aziz Karimov');
    assert.equal(displayName('  ', 'Karimov', false), 'Izlanuvchi');
    assert.equal(displayName('Aziz', '', false), 'Aziz');
    assert.equal(initialsOf('aziz', 'karimov'), 'AK');
  });
  test('teng XP — teng o‘rin', () => {
    assert.deepEqual(competitionRanks([90, 70, 70, 50, 50, 50, 10]), [1, 2, 2, 4, 4, 4, 7]);
    assert.deepEqual(competitionRanks([]), []);
  });
});

const RUN = process.env.RUN_DB_TESTS === '1';
const tag = `lbit${Date.now().toString(36)}`;

describe('reyting (PostgreSQL)', { skip: !RUN }, () => {
  const prisma = new PrismaService();
  const board = new LeaderboardService(prisma);
  const ids: string[] = [];
  let n = 0;
  const now = new Date('2026-12-09T09:00:00Z'); // chorshanba, hafta: 2026-12-07 dan
  const BIG = 9_000_000; // dev bazadagi haqiqiy foydalanuvchilardan yuqori turishi uchun

  const mk = async (role: 'STUDENT' | 'TEACHER', first: string, last: string, opts: { total: number; week: Array<[string, number]>; public?: boolean; full?: boolean }) => {
    const u = await prisma.user.create({
      data: { username: `${tag}${n++}`, email: `${tag}${n}@test.invalid`, firstName: first, lastName: last, birthYear: 2010, passwordHash: 'x', role, emailVerifiedAt: new Date() },
    });
    ids.push(u.id);
    await prisma.wallet.create({ data: { userId: u.id, totalXpEarned: opts.total, xpBalance: opts.total } });
    if (opts.public !== undefined || opts.full !== undefined) await prisma.profile.create({ data: { userId: u.id, isPublic: !!opts.public, showFullName: !!opts.full } });
    for (const [day, xp] of opts.week) {
      await prisma.xpLedger.create({
        data: { userId: u.id, eventType: 'LESSON_COMPLETE', sourceId: `s${n}`, baseXp: xp, multiplierBp: 10000, grantedXp: xp, dedupeKey: `${tag}:${n}:${day}:${xp}`, policyVersion: 't', dayKey: day, balanceAfter: 0, totalAfter: 0 },
      });
      n++;
    }
    return u;
  };

  let a = '';
  let b = '';
  let c = '';
  let teacher = '';
  let zero = '';
  before(async () => {
    a = (await mk('STUDENT', 'Aziz', 'Karimov', { total: BIG + 300, week: [['2026-12-07', BIG + 100], ['2026-12-06', 500]] })).id;
    b = (await mk('STUDENT', 'Bonu', 'Saidova', { total: BIG + 900, week: [['2026-12-08', BIG + 50], ['2026-12-09', 50]], public: true, full: true })).id;
    c = (await mk('STUDENT', 'Charos', 'Ali', { total: BIG + 300, week: [['2026-12-09', BIG + 40]] })).id;
    teacher = (await mk('TEACHER', 'Ustoz', 'X', { total: BIG * 2, week: [['2026-12-08', BIG * 2]] })).id;
    zero = (await mk('STUDENT', 'Nol', 'Y', { total: 0, week: [] })).id;
  });
  after(async () => {
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });

  test('hafta: dushanbadan oldingi XP hisoblanmaydi, ustoz kirmaydi, teng XP — teng o‘rin', async () => {
    board.resetCache();
    const v = await board.view(a, 'week', now);
    assert.equal(v.weekStart, '2026-12-07');
    const mine = v.entries.filter((e) => [a, b, c].length && ['Aziz K.', 'Bonu Saidova', 'Charos A.'].includes(e.name) && e.xp > BIG);
    assert.deepEqual(
      mine.map((e) => [e.name, e.xp]),
      [
        ['Aziz K.', BIG + 100],
        ['Bonu Saidova', BIG + 100],
        ['Charos A.', BIG + 40],
      ],
    );
    assert.equal(mine[0].rank, mine[1].rank, 'teng XP');
    assert.equal(mine[2].rank, mine[0].rank + 2);
    assert.ok(!v.entries.some((e) => e.name === 'Ustoz X.'), 'ustoz reytingda yo‘q');
    assert.equal(v.me.xp, BIG + 100);
    assert.equal(v.me.rank, mine[0].rank);
    assert.ok(mine[0].isMe && !mine[1].isMe);
  });

  test('maxfiylik: username faqat ochiq profilda', async () => {
    board.resetCache();
    const v = await board.view(a, 'week', now);
    const aziz = v.entries.find((e) => e.name === 'Aziz K.' && e.xp === BIG + 100)!;
    const bonu = v.entries.find((e) => e.name === 'Bonu Saidova')!;
    assert.equal(aziz.username, null);
    assert.match(bonu.username!, new RegExp(`^${tag}`));
  });

  test('umumiy: Wallet.totalXpEarned; XP=0 o‘quvchining o‘rni yo‘q', async () => {
    board.resetCache();
    const v = await board.view(c, 'all', now);
    const bonu = v.entries.find((e) => e.name === 'Bonu Saidova')!;
    const charos = v.entries.find((e) => e.isMe)!;
    assert.equal(bonu.xp, BIG + 900);
    assert.ok(bonu.rank < charos.rank);
    const z = await board.view(zero, 'all', now);
    assert.equal(z.me.rank, null);
    assert.equal(z.me.xp, 0);
    assert.ok(!z.entries.some((e) => e.isMe));
    void teacher;
  });
});
