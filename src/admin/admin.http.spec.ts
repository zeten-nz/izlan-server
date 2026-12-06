/**
 * HTTP: admin bosh sahifasi statistikasi va ustozlar ro'yxati (U5.1–U5.2) — haqiqiy NestJS ilovasi, DEVELOPMENT DB.
 *   RUN_DB_TESTS=1 node --test dist/admin/admin.http.spec.js
 * Faqat o'zi yaratgan foydalanuvchi va sinflarni (id bo'yicha) o'chiradi.
 */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import fastifyCookie from '@fastify/cookie';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { after, before, describe, test } from 'node:test';
import { AppModule } from '../app.module';
import { newSessionToken } from '../auth/crypto.util';
import { AppConfig } from '../config/app-config';
import { PrismaService } from '../prisma/prisma.service';

const RUN = process.env.RUN_DB_TESTS === '1';
const tag = `adm${Date.now().toString(36)}`;

describe('HTTP: admin statistikasi va ustozlar ro‘yxati', { skip: !RUN }, () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let cookieName = '';
  const userIds: string[] = [];

  const mkUser = async (name: string, role: 'STUDENT' | 'TEACHER' | 'ADMIN') => {
    const u = await prisma.user.create({
      data: { username: `${tag}${name}`, email: `${tag}${name}@test.invalid`, firstName: 'Admin', lastName: 'Test', birthYear: 1990, passwordHash: 'x', role, emailVerifiedAt: new Date() },
    });
    userIds.push(u.id);
    const t = newSessionToken();
    await prisma.session.create({ data: { userId: u.id, tokenHash: t.hash, remember: false, expiresAt: new Date(Date.now() + 3600e3) } });
    return { id: u.id, username: u.username, token: t.token };
  };

  const get = async (url: string, token?: string) => {
    const res = await app.inject({ method: 'GET', url, headers: token ? { cookie: `${cookieName}=${token}` } : {} });
    let json: Record<string, any> | null = null;
    try {
      json = res.json();
    } catch {
      json = null;
    }
    return { status: res.statusCode, json, headers: res.headers };
  };

  before(async () => {
    process.env.MAIL_DRIVER = 'console';
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter({ trustProxy: true }), { logger: false });
    await app.register(fastifyCookie);
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);
    cookieName = app.get(AppConfig).cookieName;
  });

  after(async () => {
    if (!prisma) return;
    await prisma.classroom.deleteMany({ where: { teacherId: { in: userIds } } }).catch((e) => console.error('cleanup classes', e.message));
    await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch((e) => console.error('cleanup users', e.message));
    await app?.close();
  });

  test('rol: faqat ADMIN; mehmon 401, o‘quvchi va ustoz 403', async () => {
    const s = await mkUser('s0', 'STUDENT');
    const t = await mkUser('t0', 'TEACHER');
    for (const url of ['/api/admin/stats', '/api/admin/teachers']) {
      assert.equal((await get(url)).status, 401, url);
      assert.equal((await get(url, s.token)).status, 403, url);
      assert.equal((await get(url, t.token)).status, 403, url);
    }
  });

  test('stats: sonlar, joriy oy, keshlanmaydi; yangi o‘quvchi hisobga qo‘shiladi', async () => {
    const admin = await mkUser('a1', 'ADMIN');
    const r1 = await get('/api/admin/stats', admin.token);
    assert.equal(r1.status, 200, JSON.stringify(r1.json));
    assert.equal(r1.headers['cache-control'], 'no-store');
    const s = r1.json!;
    for (const k of ['students', 'newStudentsThisWeek', 'activeThisWeek', 'teachers', 'pendingTopups', 'reviewIncomes', 'grammarInReview', 'openQuestions']) {
      assert.ok(Number.isInteger(s[k]) && s[k] >= 0, `${k}=${s[k]}`);
    }
    assert.match(s.month.month, /^\d{4}-\d{2}$/);
    assert.ok(Number.isInteger(s.month.creditedSum) && Number.isInteger(s.month.creditedCount));
    assert.ok(s.activeThisWeek <= s.students);

    await mkUser('s1', 'STUDENT');
    const r2 = await get('/api/admin/stats', admin.token);
    assert.ok(r2.json!.students >= s.students + 1, `${s.students} -> ${r2.json!.students}`);
    assert.ok(r2.json!.newStudentsThisWeek >= s.newStudentsThisWeek + 1);
  });

  test('teachers: ro‘yxat, sinflar/darslar soni; parol xeshi va sessiya qaytmaydi', async () => {
    const admin = await mkUser('a2', 'ADMIN');
    const t = await mkUser('t1', 'TEACHER');
    await prisma.classroom.create({ data: { teacherId: t.id, name: 'Spec sinf', joinCode: `${tag}`.slice(-6).toUpperCase().padEnd(6, 'X') } });
    const r = await get('/api/admin/teachers', admin.token);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const row = (r.json!.teachers as Array<Record<string, unknown>>).find((x) => x.id === t.id);
    assert.ok(row, 'yangi ustoz ro‘yxatda');
    assert.equal(row.username, t.username);
    assert.equal(row.classes, 1);
    assert.equal(row.lessons, 0);
    assert.ok(!JSON.stringify(r.json).includes('passwordHash'));
  });

  test('POST teachers: rozilik belgisisiz ustoz yaratiladi (rozilikni ustoz o‘zi beradi)', async () => {
    const admin = await mkUser('a3', 'ADMIN');
    const username = `${tag}nt`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/teachers',
      headers: { cookie: `${cookieName}=${admin.token}`, 'content-type': 'application/json' },
      payload: { firstName: 'Yangi', lastName: 'Ustoz', username, birthYear: 1990, email: `${username}@test.invalid`, password: 'Spec12345a', confirmPassword: 'Spec12345a' },
    });
    const created = await prisma.user.findUnique({ where: { username } });
    if (created) userIds.push(created.id);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(created?.role, 'TEACHER');
  });
});
