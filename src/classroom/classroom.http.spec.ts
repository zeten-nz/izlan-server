/**
 * HTTP darajasidagi integratsion test: ustoz sinfi, "Tushunmadim" savollari, doska yozuvlari (DEVELOPMENT DB).
 *   RUN_DB_TESTS=1 node --test dist/classroom/classroom.http.spec.js
 *
 * Qamrab oladi: sinf darsi (CLASS) faqat a'zoga ochiq (aks holda 404) va katalog ro'yxatiga chiqmaydi; kod bilan
 * qo'shilish; ustoz eslatmasi o'quvchiga chiqmaydi; savol faqat ochiq sahifaga; boshqa ustoz javob bera olmaydi;
 * spam chegarasi; arxivlangan sinfga savol yo'q; doska yozuvi faqat dars egasiga; kutubxonadan nusxa.
 */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import fastifyCookie from '@fastify/cookie';
import { UnprocessableEntityException, ValidationPipe, type ValidationError } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { after, before, describe, test } from 'node:test';
import { AppModule } from '../app.module';
import { newSessionToken } from '../auth/crypto.util';
import { AppConfig } from '../config/app-config';
import { PrismaService } from '../prisma/prisma.service';

const RUN = process.env.RUN_DB_TESTS === '1';
const tag = `cls${Date.now().toString(36)}`;

function toFieldErrors(errors: ValidationError[]): UnprocessableEntityException {
  const map: Record<string, string> = {};
  for (const e of errors) {
    const first = e.constraints ? Object.values(e.constraints)[0] : undefined;
    if (first) map[e.property] = first;
  }
  return new UnprocessableEntityException({ message: Object.values(map)[0] ?? "Ma'lumot noto'g'ri", errors: map });
}

const frame = { x: 10, y: 10, w: 400, h: 120, z: 0 };
const DOC = {
  schemaVersion: 1,
  pages: [
    { id: 'p1', title: 'Kirish', gate: 'free', notes: 'MAXFIY-USTOZ-ESLATMASI', blocks: [{ id: 't1', type: 'text', text: 'Salom', ...frame }] },
    {
      id: 'p2',
      title: 'Mashq',
      gate: 'correct',
      notes: '',
      blocks: [{ id: 'q1', type: 'choice', question: 'She ___', multiple: false, explanation: '', options: [{ id: 'a', text: 'is' }, { id: 'b', text: 'are' }], correctIds: ['a'], ...frame }],
    },
    { id: 'p3', title: 'Yopiq', gate: 'free', notes: '', blocks: [{ id: 't3', type: 'text', text: 'Oxiri', ...frame }] },
  ],
};

describe('HTTP: ustoz sinfi, savollar, doska', { skip: !RUN }, () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let cookieName = '';
  const userIds: string[] = [];
  let teacher = '';
  let teacher2 = '';
  let student = '';
  let outsider = '';
  let topicId = '';
  let lessonId = '';
  let classId = '';
  let joinCode = '';

  const mkUser = async (name: string, role: 'STUDENT' | 'TEACHER') => {
    const u = await prisma.user.create({
      data: { username: `${tag}${name}`, email: `${tag}${name}@test.invalid`, firstName: 'Cls', lastName: name, birthYear: 2010, passwordHash: 'x', role, emailVerifiedAt: new Date() },
    });
    userIds.push(u.id);
    const t = newSessionToken();
    await prisma.session.create({ data: { userId: u.id, tokenHash: t.hash, remember: false, expiresAt: new Date(Date.now() + 3600e3) } });
    return t.token;
  };

  const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, token?: string, body?: unknown) => {
    const res = await app.inject({
      method,
      url,
      headers: { ...(token ? { cookie: `${cookieName}=${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      payload: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json: Record<string, unknown> | null = null;
    try {
      json = res.json();
    } catch {
      json = null;
    }
    return { status: res.statusCode, json: json as Record<string, any> | null, raw: res.body };
  };

  before(async () => {
    process.env.MAIL_DRIVER = 'console';
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter({ trustProxy: true }), { logger: false });
    await app.register(fastifyCookie);
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: false, transform: true, exceptionFactory: toFieldErrors }));
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);
    cookieName = app.get(AppConfig).cookieName;
    teacher = await mkUser('t', 'TEACHER');
    teacher2 = await mkUser('t2', 'TEACHER');
    student = await mkUser('s', 'STUDENT');
    outsider = await mkUser('o', 'STUDENT');
    const topic = await prisma.topic.findFirstOrThrow({ orderBy: { id: 'asc' } });
    topicId = topic.id;
  });

  after(async () => {
    // Dars muallifi Restrict: avval darslar, keyin foydalanuvchilar (sinf/savol/doska — cascade)
    await prisma.lesson.deleteMany({ where: { author: { username: { startsWith: tag } } } }).catch((e) => console.error('cleanup lessons', e.message));
    await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch((e) => console.error('cleanup users', e.message));
    await app.close();
  });

  test('ustoz shablon bilan dars yaratadi: doira CLASS, katalog huquqi yo‘q', async () => {
    const r = await call('POST', '/api/staff/lessons', teacher, { topicId, title: `${tag} dars`, doc: DOC });
    assert.equal(r.status, 200, r.raw);
    lessonId = r.json!.id;
    const g = await call('GET', `/api/staff/lessons/${lessonId}`, teacher);
    assert.equal(g.json!.scope, 'CLASS');
    assert.equal((await call('POST', '/api/staff/lessons', teacher, { topicId, title: 'x', scope: 'CATALOG' })).status, 403);
    assert.equal((await call('PUT', `/api/staff/lessons/${lessonId}/scope`, teacher, { scope: 'CATALOG' })).status, 403);
    assert.equal((await call('POST', `/api/staff/lessons/${lessonId}/publish`, teacher)).status, 200);
  });

  test("sinf: yaratish, havola faqat https, kod bilan qo'shilish", async () => {
    assert.equal((await call('POST', '/api/staff/classes', teacher, { name: 'A', helpLink: 'javascript:alert(1)' })).status, 400);
    const c = await call('POST', '/api/staff/classes', teacher, { name: `${tag} 7-B`, room: '109-xona', helpLink: 'https://t.me/x' });
    assert.equal(c.status, 200, c.raw);
    classId = c.json!.id;
    joinCode = c.json!.joinCode;
    // Boshqa ustoz bu sinfni ko'rmaydi va unga dars biriktira olmaydi
    assert.equal((await call('GET', `/api/staff/classes/${classId}`, teacher2)).status, 403);
    assert.equal((await call('POST', `/api/staff/classes/${classId}/lessons`, teacher2, { lessonId })).status, 403);
    // Ustoz faqat o'z darsini biriktiradi
    const other = await call('POST', '/api/staff/lessons', teacher2, { topicId, title: `${tag} begona` });
    assert.equal((await call('POST', `/api/staff/classes/${classId}/lessons`, teacher, { lessonId: other.json!.id })).status, 403);
    assert.equal((await call('POST', `/api/staff/classes/${classId}/lessons`, teacher, { lessonId })).status, 200);
  });

  test("sinf darsi: a'zo bo'lmaganga 404, katalog ro'yxatida yo'q", async () => {
    assert.equal((await call('GET', `/api/learning/lessons/${lessonId}`, student)).status, 404);
    const list = await call('GET', `/api/learning/topics/${topicId}/lessons`, student);
    if (list.status === 200) assert.ok(!(list.json!.lessons as { id: string }[]).some((l) => l.id === lessonId), "sinf darsi katalogga chiqmasligi kerak");
    assert.equal((await call('POST', '/api/learning/classes/join', student, { code: 'ZZZZZZ' })).status, 404);
    const j = await call('POST', '/api/learning/classes/join', student, { code: joinCode.toLowerCase().replace(/^(...)/, '$1-') });
    assert.equal(j.status, 200, j.raw);
    assert.equal(j.json!.already, false);
    assert.equal((await call('POST', '/api/learning/classes/join', student, { code: joinCode })).json!.already, true);
  });

  test("a'zo dars ko'radi: sinf ma'lumoti bor, ustoz eslatmasi va to'g'ri javob YO'Q", async () => {
    const v = await call('GET', `/api/learning/lessons/${lessonId}`, student);
    assert.equal(v.status, 200, v.raw);
    assert.equal(v.json!.classroom.id, classId);
    assert.equal(v.json!.classroom.canAsk, true);
    assert.doesNotMatch(v.raw, /MAXFIY-USTOZ-ESLATMASI/);
    assert.doesNotMatch(v.raw, /correctIds/);
    assert.equal(v.json!.unlocked, 2, '3-sahifa javobsiz yopiq');
    const cls = await call('GET', '/api/learning/classes', student);
    assert.equal((cls.json!.classes as { id: string; lessons: unknown[] }[]).find((c) => c.id === classId)?.lessons.length, 1);
  });

  test("savol: faqat ochiq sahifaga, faqat a'zo; chegaralar", async () => {
    assert.equal((await call('POST', `/api/learning/lessons/${lessonId}/questions`, student, { pageId: 'p3', kind: 'WHY' })).status, 403);
    assert.equal((await call('POST', `/api/learning/lessons/${lessonId}/questions`, student, { pageId: 'nope', kind: 'WHY' })).status, 404);
    assert.equal((await call('POST', `/api/learning/lessons/${lessonId}/questions`, student, { pageId: 'p1', kind: 'HACK' })).status, 422);
    assert.equal((await call('POST', `/api/learning/lessons/${lessonId}/questions`, outsider, { pageId: 'p1', kind: 'WHY' })).status, 404);
    for (let i = 0; i < 3; i++) {
      const r = await call('POST', `/api/learning/lessons/${lessonId}/questions`, student, { pageId: 'p1', kind: 'NOT_UNDERSTOOD', text: `savol ${i}` });
      assert.equal(r.status, 200, r.raw);
    }
    // 4-ochiq savol shu sahifada — rad
    assert.equal((await call('POST', `/api/learning/lessons/${lessonId}/questions`, student, { pageId: 'p1', kind: 'WHY' })).status, 409);
  });

  test("ustoz qutisi: guruhlash; boshqa ustoz javob bera olmaydi; javob o'quvchiga boradi", async () => {
    const inbox = await call('GET', `/api/staff/questions?classId=${classId}`, teacher);
    assert.equal(inbox.status, 200);
    const groups = inbox.json!.groups as { pageId: string; count: number; students: number }[];
    assert.deepEqual(groups.map((g) => [g.pageId, g.count, g.students]), [['p1', 3, 1]]);
    const qs = inbox.json!.questions as { id: string }[];
    assert.equal((await call('GET', '/api/staff/questions', teacher2)).json!.questions.length, 0);
    assert.equal((await call('POST', `/api/staff/questions/${qs[0].id}/reply`, teacher2, { text: 'begona' })).status, 403);
    assert.equal((await call('POST', `/api/staff/questions/${qs[0].id}/reply`, teacher, { text: 'Ertaga 109-xonada' })).status, 200);
    const g = await call('POST', `/api/staff/questions/group/${lessonId}/p1/reply`, teacher, { text: 'Hammaga: keyingi darsda' });
    assert.equal(g.json!.updated, 2);
    const all = await call('GET', '/api/staff/questions?status=all', teacher);
    assert.equal(all.json!.questions.length, 3, '"Hammasi" filtri barcha holatlarni qaytaradi');

    const unread = await call('GET', '/api/learning/questions/unread', student);
    assert.equal(unread.json!.unread, 3);
    const mine = await call('GET', '/api/learning/questions', student);
    assert.ok((mine.json!.questions as { reply: { text: string } | null }[]).every((q) => q.reply));
    await call('POST', '/api/learning/questions/seen', student, {});
    assert.equal((await call('GET', '/api/learning/questions/unread', student)).json!.unread, 0);
    // O'quvchi boshqa o'quvchining savolini yopa olmaydi
    assert.equal((await call('POST', `/api/learning/questions/${qs[0].id}/resolve`, outsider)).status, 404);
    assert.equal((await call('POST', `/api/learning/questions/${qs[0].id}/resolve`, student)).status, 200);
  });

  test('arxivlangan sinf: savol yuborilmaydi, yangi qo‘shilish yo‘q, dars ochiq qoladi', async () => {
    assert.equal((await call('POST', `/api/staff/classes/${classId}/archive`, teacher)).status, 200);
    assert.equal((await call('POST', `/api/learning/lessons/${lessonId}/questions`, student, { pageId: 'p1', kind: 'WHY' })).status, 409);
    assert.equal((await call('POST', '/api/learning/classes/join', outsider, { code: joinCode })).status, 404);
    assert.equal((await call('GET', `/api/learning/lessons/${lessonId}`, student)).status, 200);
    assert.equal((await call('POST', `/api/staff/classes/${classId}/unarchive`, teacher)).status, 200);
  });

  test('doska: faqat dars egasi saqlaydi/o‘qiydi; taqdimotda eslatma bor', async () => {
    const strokes = [{ tool: 'arrow', color: '#ff4a22', width: 6, points: [10, 10, 200, 120] }];
    assert.equal((await call('PUT', `/api/staff/lessons/${lessonId}/board/p1`, teacher2, { strokes })).status, 403);
    assert.equal((await call('PUT', `/api/staff/lessons/${lessonId}/board/p1`, student, { strokes })).status, 403);
    assert.equal((await call('PUT', `/api/staff/lessons/${lessonId}/board/p1`, teacher, { strokes: [{ tool: 'pen', color: 'x', width: 1, points: [] }] })).status, 422);
    assert.equal((await call('PUT', `/api/staff/lessons/${lessonId}/board/p1`, teacher, { strokes })).status, 200);
    const p = await call('GET', `/api/staff/lessons/${lessonId}/present`, teacher);
    assert.equal(p.status, 200);
    assert.equal(p.json!.source, 'published');
    assert.equal(p.json!.notes.p1, 'MAXFIY-USTOZ-ESLATMASI');
    assert.equal(p.json!.pages.length, 3, 'taqdimotda hamma sahifa ochiq');
    assert.doesNotMatch(JSON.stringify(p.json!.pages), /correctIds|MAXFIY/);
    assert.deepEqual(p.json!.board.p1, strokes);
    assert.equal((await call('PUT', `/api/staff/lessons/${lessonId}/board/p1`, teacher, { strokes: [] })).status, 200);
    assert.equal((await call('GET', `/api/staff/lessons/${lessonId}/board`, teacher)).json!.p1, undefined);
  });

  test("kutubxona: faqat nashr qilingan katalog darsi; nusxa ustozniki (CLASS)", async () => {
    // Sinf darsi kutubxonada yo'q va undan nusxa olinmaydi
    const lib = await call('GET', '/api/staff/library', teacher2);
    assert.ok(!(lib.json!.lessons as { id: string }[]).some((l) => l.id === lessonId));
    assert.equal((await call('POST', `/api/staff/library/${lessonId}/copy`, teacher2, {})).status, 404);
    // Vaqtincha katalogga o'tkazamiz (test ichida), nusxa olamiz, qaytaramiz
    await prisma.lesson.update({ where: { id: lessonId }, data: { scope: 'CATALOG' } });
    try {
      const c = await call('POST', `/api/staff/library/${lessonId}/copy`, teacher2, {});
      assert.equal(c.status, 200, c.raw);
      const copy = await prisma.lesson.findUniqueOrThrow({ where: { id: c.json!.id } });
      assert.equal(copy.scope, 'CLASS');
      assert.equal(copy.copiedFromId, lessonId);
      assert.equal(copy.publishedVersionId, null, 'nusxa qoralama sifatida');
    } finally {
      await prisma.lesson.update({ where: { id: lessonId }, data: { scope: 'CLASS' } });
    }
  });

  test("sinfdan chiqish: dars yana yopiladi", async () => {
    assert.equal((await call('DELETE', `/api/learning/classes/${classId}`, student)).status, 200);
    assert.equal((await call('GET', `/api/learning/lessons/${lessonId}`, student)).status, 404);
  });
});
