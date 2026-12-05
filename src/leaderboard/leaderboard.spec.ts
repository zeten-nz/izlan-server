/**
 * Reyting: sof qoidalar (har doim) + PostgreSQL integratsiyasi (RUN_DB_TESTS=1, faqat DEVELOPMENT bazasi).
 *   node --test dist/leaderboard/leaderboard.spec.js
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { PrismaService } from '../prisma/prisma.service';
import { competitionRanks, initialsOf, pseudonym, publicIdentity, weekStartKey } from './leaderboard.rules';
import { LeaderboardService } from './leaderboard.service';

describe('reyting qoidalari', () => {
  test('hafta dushanbadan boshlanadi', () => {
    assert.equal(weekStartKey('2026-12-07'), '2026-12-07'); // dushanba
    assert.equal(weekStartKey('2026-12-06'), '2026-11-30'); // yakshanba → oldingi dushanba
    assert.equal(weekStartKey('2026-12-09'), '2026-12-07');
    assert.equal(weekStartKey('2027-01-02'), '2026-12-28'); // yil chegarasi
  });
  test('maxfiylik profil qoidasi bilan bir xil', () => {
    const u = { userId: 'u-1', username: 'aziz_k', firstName: 'Aziz', lastName: 'Karimov' };
    const closed = publicIdentity({ ...u, isPublic: false, showFullName: true });
    assert.deepEqual(closed, { name: pseudonym('u-1'), initials: 'I', username: null });
    assert.match(closed.name, /^Izlanuvchi #\d{4}$/);
    assert.ok(!closed.name.includes('Aziz'));
    assert.deepEqual(publicIdentity({ ...u, isPublic: true, showFullName: false }), { name: '@aziz_k', initials: 'AZ', username: 'aziz_k' });
    assert.deepEqual(publicIdentity({ ...u, isPublic: true, showFullName: true }), { name: 'Aziz Karimov', initials: 'AK', username: 'aziz_k' });
    assert.equal(pseudonym('u-1'), pseudonym('u-1'), 'barqaror');
    assert.notEqual(pseudonym('u-1'), pseudonym('u-2'));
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
    const mine = v.entries.filter((e) => e.xp > BIG && e.xp < BIG * 2);
    assert.deepEqual(
      mine.map((e) => e.xp),
      [BIG + 100, BIG + 100, BIG + 40],
    );
    assert.ok(mine.some((e) => e.name === 'Bonu Saidova'));
    assert.equal(mine[0].rank, mine[1].rank, 'teng XP');
    assert.equal(mine[2].rank, mine[0].rank + 2);
    assert.ok(!v.entries.some((e) => e.xp >= BIG * 2), 'ustoz reytingda yo‘q');
    assert.equal(v.me.xp, BIG + 100);
    assert.equal(v.me.rank, mine[0].rank);
    assert.ok(mine.filter((e) => e.xp === BIG + 100).some((e) => e.isMe));
  });

  test('maxfiylik: yopiq profil — taxallus, ism ham username ham yo‘q', async () => {
    board.resetCache();
    const v = await board.view(a, 'week', now);
    const aziz = v.entries.find((e) => e.isMe)!;
    const bonu = v.entries.find((e) => e.name === 'Bonu Saidova')!;
    assert.equal(aziz.name, pseudonym(a));
    assert.equal(aziz.username, null);
    assert.ok(!v.entries.some((e) => e.name.includes('Aziz') || e.name.includes('Charos')));
    assert.match(bonu.username!, new RegExp(`^${tag}`));
    assert.equal(v.me.name, 'Aziz Karimov', 'o‘ziga o‘z ismi');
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
