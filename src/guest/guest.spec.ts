/**
 * Mehmon rejimi: token (har doim) + PostgreSQL integratsiyasi (RUN_DB_TESTS=1, faqat DEVELOPMENT bazasi).
 *   node --test dist/guest/guest.spec.js
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { AppConfig } from '../config/app-config';
import { LeaderboardService } from '../leaderboard/leaderboard.service';
import { PrismaService } from '../prisma/prisma.service';
import { CLAIM_TTL_MS, IN_PROGRESS_TTL_MS, guestKey, signState, verifyState, type GuestState } from './guest-token';
import { GuestService } from './guest.service';

describe('mehmon test tokeni', () => {
  const key = guestKey('secret-a');
  const s: GuestState = { v: 1, d: 'dir', q: ['q1'], a: [], t: 1_000_000 };

  test('imzolangan holat qaytadi', () => {
    assert.deepEqual(verifyState(signState(s, key), key, 1_000_001), s);
  });
  test('boshqa kalit, o‘zgartirilgan tana, yaroqsiz shakl — rad', () => {
    const tok = signState(s, key);
    assert.equal(verifyState(tok, guestKey('secret-b'), 1_000_001), null);
    const [body, mac] = tok.split('.');
    const forged = Buffer.from(JSON.stringify({ ...s, a: [{ questionId: 'q1', choice: 0, correct: true, levelOrd: 1 }] })).toString('base64url');
    assert.equal(verifyState(`${forged}.${mac}`, key, 1_000_001), null);
    assert.equal(verifyState(`${body}.${mac}.x`, key, 1_000_001), null);
    assert.equal(verifyState(42, key), null);
    assert.equal(verifyState('x'.repeat(20_000), key), null);
  });
  test('muddat: tugallanmagan 24 soat, natija 7 kun', () => {
    assert.equal(verifyState(signState(s, key), key, s.t + IN_PROGRESS_TTL_MS + 1), null);
    const done: GuestState = { ...s, f: { score: 80, ord: 2, at: s.t + 60_000 } };
    assert.ok(verifyState(signState(done, key), key, done.f!.at + CLAIM_TTL_MS - 1));
    assert.equal(verifyState(signState(done, key), key, done.f!.at + CLAIM_TTL_MS + 1), null);
  });
});

const RUN = process.env.RUN_DB_TESTS === '1';
const tag = `gst${Date.now().toString(36)}`;

describe('mehmon rejimi (PostgreSQL)', { skip: !RUN }, () => {
  const prisma = new PrismaService();
  const board = new LeaderboardService(prisma);
  const guest = new GuestService(prisma, { authSecret: 'test-secret-guest' } as AppConfig);
  const ids: string[] = [];
  let directionId = '';
  let n = 0;

  const mkStudent = async () => {
    const u = await prisma.user.create({
      data: { username: `${tag}${n++}`, email: `${tag}${n}@test.invalid`, firstName: 'Mehmon', lastName: 'Test', birthYear: 2010, passwordHash: 'x', role: 'STUDENT', emailVerifiedAt: new Date() },
    });
    ids.push(u.id);
    return u.id;
  };

  /** Testni oxirigacha: har doim birinchi variant. */
  const finish = async () => {
    let v = await guest.start(directionId);
    for (let i = 0; i < 80 && v.status === 'IN_PROGRESS'; i++) {
      v = await guest.answer(v.token, v.question.id, 0);
    }
    assert.equal(v.status, 'DONE');
    return v as Extract<typeof v, { status: 'DONE' }>;
  };

  before(async () => {
    const withQ = await prisma.question.groupBy({ by: ['directionId'], _count: { _all: true } });
    const d = await prisma.direction.findFirst({ where: { active: true, id: { in: withQ.map((x) => x.directionId) } } });
    assert.ok(d, 'dev bazada test savollari bor faol yo‘nalish kerak (db:seed:placement)');
    directionId = d.id;
  });
  after(async () => {
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });

  test('ochiq katalog: faqat faol yo‘nalishlar, savol javoblari yo‘q', async () => {
    const c = await guest.catalog();
    assert.ok(c.length > 0);
    assert.ok(c.some((d) => d.id === directionId && d.placementReady));
    assert.ok(!JSON.stringify(c).includes('correctIndex'));
  });

  test('mehmon testi: savolda to‘g‘ri javob ko‘rinmaydi, oxirida natija', async () => {
    const v = await guest.start(directionId);
    assert.equal(v.status, 'IN_PROGRESS');
    assert.ok(!('correctIndex' in (v as { question: object }).question));
    await assert.rejects(guest.answer(v.token, '00000000-0000-0000-0000-000000000000', 0), /allaqachon/);
    await assert.rejects(guest.answer(`${v.token}x`, (v as { question: { id: string } }).question.id, 0), /buzilgan/);
    const done = await finish();
    assert.ok(done.resultOrd >= 1 && done.resultCode);
    assert.equal(done.total, done.correct + done.wrong.length);
    await assert.rejects(guest.answer(done.token, 'x', 0), /tugagan/);
  });

  test('biriktirish: yangi o‘quvchi — daraja yoziladi; ikkinchi marta — dublikat yo‘q', async () => {
    const done = await finish();
    const uid = await mkStudent();
    const r1 = await guest.claim(uid, done.token);
    assert.equal(r1.applied, true);
    const ud = await prisma.userDirection.findUniqueOrThrow({ where: { userId_directionId: { userId: uid, directionId } } });
    assert.equal(ud.currentLevelOrd, done.resultOrd);
    assert.equal(ud.placedBy, 'UNKNOWN');
    const r2 = await guest.claim(uid, done.token);
    assert.equal(r2.duplicate, true);
    assert.equal(await prisma.placementAttempt.count({ where: { userId: uid } }), 1);
    assert.equal(await prisma.userMistake.count({ where: { userId: uid } }), done.wrong.length);
  });

  test('biriktirish: progressi bor yo‘nalish darajasi o‘zgarmaydi; tugamagan test biriktirilmaydi', async () => {
    const uid = await mkStudent();
    await prisma.userDirection.create({ data: { userId: uid, directionId, currentLevelOrd: 3, placedBy: 'ZERO' } });
    const done = await finish();
    const r = await guest.claim(uid, done.token);
    assert.equal(r.applied, false);
    const ud = await prisma.userDirection.findUniqueOrThrow({ where: { userId_directionId: { userId: uid, directionId } } });
    assert.equal(ud.currentLevelOrd, 3);
    const started = await guest.start(directionId);
    await assert.rejects(guest.claim(uid, started.token), /tugamagan/);
  });

  test('ochiq reyting: top-10, hech kim "men" emas', async () => {
    board.resetCache();
    const v = await board.publicTop('week');
    assert.ok(v.entries.length <= 10);
    assert.ok(v.entries.every((e) => !e.isMe));
  });
});
