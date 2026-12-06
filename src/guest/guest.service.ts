import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isPaidCourse } from '../billing/billing.rules';
import { AppConfig } from '../config/app-config';
import { MAX_DIRECTIONS } from '../learning/learning.service';
import { nextUnknownStep, pct, pickDiverse, pickNextDiverse, type Answer } from '../learning/placement.engine';
import { PrismaService } from '../prisma/prisma.service';
import { guestKey, signState, verifyState, type GuestState } from './guest-token';

type Level = { id: string; ord: number; code: string; title: string };

/**
 * Mehmon rejimi (docs/izlan-2.0/08-QISM-7): kirmagan foydalanuvchi katalogni ko'radi va daraja testini
 * ro'yxatsiz topshiradi ("Darajamni bilmayman" rejimi — A1 dan pog'onama-pog'ona, o'quvchi testi bilan bir xil dvigatel).
 * Holat bazada emas, imzolangan tokenda (guest-token.ts). Ro'yxatdan o'tgach `claim` natijani akkauntga yozadi.
 */
@Injectable()
export class GuestService {
  private readonly key: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    cfg: AppConfig,
  ) {
    this.key = guestKey(cfg.authSecret);
  }

  /** Ochiq katalog: faqat faol yo'nalishlar, daraja va mavzu nomlari (dars mazmuni yo'q). */
  async catalog() {
    const [directions, withQuestions] = await Promise.all([
      this.prisma.direction.findMany({
        where: { active: true },
        orderBy: { sortOrder: 'asc' },
        include: { levels: { orderBy: { ord: 'asc' }, include: { topics: { orderBy: { ord: 'asc' }, select: { id: true, ord: true, title: true } } } } },
      }),
      this.prisma.question.groupBy({ by: ['directionId'], _count: { _all: true } }),
    ]);
    const ready = new Set(withQuestions.map((q) => q.directionId));
    return directions.map((d) => ({
      id: d.id,
      slug: d.slug,
      kind: d.kind,
      title: d.title,
      description: d.description,
      monthlyPriceUzs: isPaidCourse(d.monthlyPriceUzs) ? d.monthlyPriceUzs : null,
      placementReady: ready.has(d.id),
      levels: d.levels.map((l) => ({
        ord: l.ord,
        code: l.code,
        title: l.title,
        summary: l.summary,
        canDo: l.canDo,
        topics: l.topics.map((t) => ({ id: t.id, ord: t.ord, title: t.title })),
      })),
    }));
  }

  // ───────────── Mehmon daraja testi ─────────────

  private async direction(directionId: string) {
    const d = await this.prisma.direction.findUnique({
      where: { id: directionId },
      include: { levels: { orderBy: { ord: 'asc' }, select: { id: true, ord: true, code: true, title: true } } },
    });
    if (!d || !d.active) throw new NotFoundException("Yo'nalish topilmadi");
    return d;
  }

  async start(directionId: string) {
    const d = await this.direction(directionId);
    const first = d.levels[0];
    const pool = first ? await this.prisma.question.findMany({ where: { levelId: first.id, directionId }, select: { id: true, ruleId: true } }) : [];
    if (!pool.length) throw new BadRequestException("Bu yo'nalish uchun test savollari hali yo'q");
    const state: GuestState = { v: 1, d: d.id, q: [pickDiverse(pool, 1)[0].id], a: [], t: Date.now() };
    return this.view(state, d);
  }

  private read(token: unknown): GuestState {
    const s = verifyState(token, this.key);
    if (!s) throw new BadRequestException('Test muddati tugagan yoki buzilgan. Qaytadan boshlang');
    return s;
  }

  async answer(token: unknown, questionId: string, choice: number) {
    const s = this.read(token);
    if (s.f) throw new ConflictException('Test tugagan');
    if (s.q[s.a.length] !== questionId) throw new ConflictException('Bu savol allaqachon javoblangan');
    const d = await this.direction(s.d);
    const q = await this.prisma.question.findUnique({ where: { id: questionId }, include: { level: { select: { ord: true } } } });
    if (!q || q.directionId !== s.d) throw new NotFoundException('Savol topilmadi');
    if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) throw new BadRequestException('Variantni tanlang');

    const answers: Answer[] = [...s.a, { questionId, choice, correct: choice === q.correctIndex, levelOrd: q.level.ord }];
    const counts = await this.prisma.question.groupBy({ by: ['levelId'], where: { directionId: s.d }, _count: { _all: true } });
    const bank = new Map(counts.map((c) => [c.levelId, c._count._all]));
    const available = (ord: number) => {
      const lv = d.levels.find((l) => l.ord === ord);
      return !!lv && (bank.get(lv.id) ?? 0) > answers.filter((a) => a.levelOrd === ord).length;
    };

    const next: GuestState = { ...s, a: answers };
    const step = nextUnknownStep(answers, d.levels.length, available);
    let resultOrd: number | null = step.type === 'done' ? step.resultOrd : null;
    if (step.type === 'ask') {
      const lv = d.levels.find((l) => l.ord === step.levelOrd)!;
      const [pool, askedHere] = await Promise.all([
        this.prisma.question.findMany({ where: { levelId: lv.id, id: { notIn: s.q } }, select: { id: true, ruleId: true } }),
        this.prisma.question.findMany({ where: { levelId: lv.id, id: { in: s.q } }, select: { ruleId: true } }),
      ]);
      const nq = pickNextDiverse(pool, askedHere.map((x) => x.ruleId));
      if (nq) next.q = [...s.q, nq.id];
      else resultOrd = step.levelOrd;
    }
    if (resultOrd !== null) {
      next.f = { score: pct(answers.filter((a) => a.correct).length, answers.length), ord: resultOrd, at: Date.now() };
    }
    return this.view(next, d);
  }

  /** Token + joriy savol yoki natija. */
  private async view(s: GuestState, d: { id: string; slug: string; title: string; levels: Level[] }) {
    const token = signState(s, this.key);
    const base = { token, directionId: d.id, directionSlug: d.slug, directionTitle: d.title };
    if (!s.f) {
      const q = await this.prisma.question.findUniqueOrThrow({ where: { id: s.q[s.a.length] } });
      const lv = d.levels.find((l) => l.id === q.levelId);
      return {
        ...base,
        status: 'IN_PROGRESS' as const,
        index: s.a.length + 1,
        stage: lv ? { ord: lv.ord, code: lv.code, of: d.levels.length } : null,
        question: { id: q.id, prompt: q.prompt, instruction: q.instruction, options: q.options },
      };
    }
    const questions = await this.prisma.question.findMany({
      where: { id: { in: s.a.filter((a) => !a.correct).map((a) => a.questionId) } },
      include: { rule: { select: { title: true } }, level: { select: { code: true } } },
    });
    const byId = new Map(questions.map((q) => [q.id, q]));
    const result = d.levels.find((l) => l.ord === s.f!.ord);
    return {
      ...base,
      status: 'DONE' as const,
      scorePct: s.f.score,
      correct: s.a.filter((a) => a.correct).length,
      total: s.a.length,
      resultOrd: s.f.ord,
      resultCode: result?.code ?? null,
      resultTitle: result?.title ?? null,
      levels: d.levels.map((l) => ({ ord: l.ord, code: l.code, title: l.title })),
      perLevel: d.levels
        .map((l) => {
          const inLevel = s.a.filter((a) => a.levelOrd === l.ord);
          return { code: l.code, total: inLevel.length, correct: inLevel.filter((a) => a.correct).length };
        })
        .filter((l) => l.total > 0),
      wrong: s.a
        .filter((a) => !a.correct && byId.has(a.questionId))
        .map((a) => {
          const q = byId.get(a.questionId)!;
          return {
            prompt: q.prompt,
            options: q.options,
            chosenIndex: a.choice,
            correctIndex: q.correctIndex,
            correctSentence: q.correctSentence,
            levelCode: q.level.code,
            ruleTitle: q.rule.title,
          };
        }),
    };
  }

  /**
   * Ro'yxatdan o'tgan o'quvchi mehmon natijasini o'ziga biriktiradi.
   *  - yo'nalish tanlanmagan bo'lsa — tanlanadi (MAX_DIRECTIONS chegarasi bilan);
   *  - yo'nalishda allaqachon daraja bo'lsa (progress bor) — daraja O'ZGARTIRILMAYDI, faqat test tarixi yoziladi;
   *  - bir token ikki marta biriktirilsa — bitta yozuv (finishedAt bo'yicha idempotent).
   */
  async claim(userId: string, token: unknown) {
    const s = this.read(token);
    if (!s.f) throw new BadRequestException('Test hali tugamagan');
    const f = s.f;
    await this.direction(s.d);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      const finishedAt = new Date(f.at);
      const dup = await tx.placementAttempt.findFirst({ where: { userId, directionId: s.d, done: true, finishedAt }, select: { id: true } });
      let ud = await tx.userDirection.findUnique({ where: { userId_directionId: { userId, directionId: s.d } } });
      if (dup) return { placementId: dup.id, directionId: s.d, applied: false, duplicate: true };
      if (!ud) {
        const n = await tx.userDirection.count({ where: { userId } });
        if (n >= MAX_DIRECTIONS) throw new ConflictException(`Ko'pi bilan ${MAX_DIRECTIONS} ta yo'nalish tanlash mumkin`);
        ud = await tx.userDirection.create({ data: { userId, directionId: s.d } });
      }
      const attempt = await tx.placementAttempt.create({
        data: {
          userId,
          directionId: s.d,
          mode: 'UNKNOWN',
          questionIds: s.q,
          answers: s.a as unknown as Prisma.InputJsonValue,
          done: true,
          scorePct: f.score,
          outcome: 'PLACED',
          resultOrd: f.ord,
          createdAt: new Date(s.t),
          finishedAt,
        },
      });
      for (const a of s.a.filter((x) => !x.correct)) {
        await tx.userMistake.upsert({
          where: { userId_questionId: { userId, questionId: a.questionId } },
          create: { userId, questionId: a.questionId, lastChoice: a.choice },
          update: { count: { increment: 1 }, lastChoice: a.choice, lastAt: new Date() },
        });
      }
      const applied = ud.currentLevelOrd === null;
      if (applied) {
        await tx.userDirection.update({
          where: { id: ud.id },
          data: { currentLevelOrd: f.ord, levelAccess: 'SEQUENTIAL', placedBy: 'UNKNOWN' },
        });
      }
      return { placementId: attempt.id, directionId: s.d, applied, duplicate: false };
    });
  }
}
