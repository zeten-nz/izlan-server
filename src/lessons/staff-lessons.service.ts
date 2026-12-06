import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { GrammarService } from '../grammar/grammar.service';
import { Prisma } from '@prisma/client';
import type { PublicUser } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { AssetsService } from './assets.service';
import { emptyDoc, isInteractive, parseDoc, publishIssues, type LessonDoc } from './doc.schema';
import { collectGrammarRefs, grammarIssues, registryVersionIssue } from './grammar-check';
import { collectMediaRefs, mediaIssues } from './media-check';
import { checkAnswer, projectPage } from './player';
import { parseStrokes } from '../classroom/board';
import type { LessonScope } from '@prisma/client';

@Injectable()
export class StaffLessonsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly assets: AssetsService,
    private readonly grammar: GrammarService,
  ) {}

  private invalid(issues: { path: string; message: string }[]): UnprocessableEntityException {
    return new UnprocessableEntityException({ message: issues[0]?.message ?? "Dars hujjati noto'g'ri", issues });
  }

  /** Dars egasi yoki ADMIN. */
  private async own(user: PublicUser, id: string) {
    const lesson = await this.prisma.lesson.findUnique({ where: { id } });
    if (!lesson) throw new NotFoundException('Dars topilmadi');
    if (lesson.authorId !== user.id && user.role !== 'ADMIN') throw new ForbiddenException("Bu dars sizniki emas");
    return lesson;
  }

  private async draftOf(lessonId: string) {
    const draft = await this.prisma.lessonVersion.findFirst({ where: { lessonId, status: 'DRAFT' } });
    if (!draft) throw new NotFoundException('Qoralama topilmadi');
    return draft;
  }

  /** Mavzu tanlash uchun: yo'nalish → daraja → mavzu. */
  async catalog() {
    const directions = await this.prisma.direction.findMany({
      orderBy: { sortOrder: 'asc' },
      include: { levels: { orderBy: { ord: 'asc' }, include: { topics: { orderBy: { ord: 'asc' } } } } },
    });
    return {
      directions: directions.map((d) => ({
        id: d.id,
        title: d.title,
        levels: d.levels.map((l) => ({
          id: l.id,
          code: l.code,
          title: l.title,
          topics: l.topics.map((t) => ({ id: t.id, ord: t.ord, title: t.title })),
        })),
      })),
    };
  }

  /**
   * Izlan katalogiga (hamma o'quvchilarga) dars chiqarish huquqi: ADMIN yoki katalog darslari muallifi bo'lgan ustoz
   * (Izlan kontent jamoasi). Qolgan ustozlar faqat o'z sinflari uchun dars yaratadi.
   */
  async canCatalog(user: PublicUser): Promise<boolean> {
    if (user.role === 'ADMIN') return true;
    return (await this.prisma.lesson.count({ where: { authorId: user.id, scope: 'CATALOG' } })) > 0;
  }

  async list(user: PublicUser) {
    const lessons = await this.prisma.lesson.findMany({
      where: user.role === 'ADMIN' ? {} : { authorId: user.id },
      orderBy: { updatedAt: 'desc' },
      include: { topic: { include: { level: { include: { direction: true } } } }, published: { select: { rev: true, publishedAt: true } } },
    });
    return {
      canCatalog: await this.canCatalog(user),
      lessons: lessons.map((l) => ({
        id: l.id,
        title: l.title,
        updatedAt: l.updatedAt,
        published: l.published ? { rev: l.published.rev, at: l.published.publishedAt } : null,
        scope: l.scope,
        topic: {
          id: l.topic.id,
          title: l.topic.title,
          ord: l.topic.ord,
          levelId: l.topic.levelId,
          levelCode: l.topic.level.code,
          levelOrd: l.topic.level.ord,
          directionId: l.topic.level.directionId,
          directionTitle: l.topic.level.direction.title,
        },
        /** Dastur tartibi: yo'nalish → daraja → mavzu → dars (ro'yxatni "tartib bo'yicha" saralash uchun) */
        order: [l.topic.level.direction.sortOrder, l.topic.level.ord, l.topic.ord, l.sortOrder],
      })),
    };
  }

  /**
   * Darsni mavzu oxiriga qo'shadi: sortOrder = MAX + 100. Mavzu qatori qulflanadi, shuning uchun parallel
   * yaratishda bir xil qiymat chiqmaydi (chiqsa ham, tartib createdAt, id bo'yicha deterministik).
   */
  private createInTopic(topicId: string, data: Omit<Prisma.LessonUncheckedCreateInput, 'topicId' | 'sortOrder'>) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Topic" WHERE id = ${topicId} FOR UPDATE`;
      const last = await tx.lesson.aggregate({ where: { topicId }, _max: { sortOrder: true } });
      return tx.lesson.create({ data: { ...data, topicId, sortOrder: (last._max.sortOrder ?? 0) + 100 } });
    });
  }

  /** So'ralgan ko'rinish doirasi: katalog faqat huquqi borlarga; berilmasa — huquqi bo'lsa katalog, aks holda sinf. */
  private async resolveScope(user: PublicUser, wanted?: LessonScope): Promise<LessonScope> {
    const can = await this.canCatalog(user);
    if (wanted === 'CATALOG' && !can) throw new ForbiddenException("Izlan katalogiga dars qo'shish huquqi yo'q");
    return wanted ?? (user.role === 'ADMIN' ? 'CATALOG' : 'CLASS');
  }

  /** Yangi dars. `doc` — shablon (mijozdagi tayyor shablonlardan); bo'lmasa bo'sh dars. */
  async create(user: PublicUser, topicId: string, title: string, opts: { doc?: unknown; scope?: LessonScope } = {}) {
    const topic = await this.prisma.topic.findUnique({ where: { id: topicId } });
    if (!topic) throw new NotFoundException('Mavzu topilmadi');
    let doc: LessonDoc = emptyDoc();
    if (opts.doc !== undefined) {
      const parsed = parseDoc(opts.doc);
      if (!parsed.ok) throw this.invalid(parsed.issues);
      doc = parsed.doc;
    }
    const scope = await this.resolveScope(user, opts.scope);
    const lesson = await this.createInTopic(topicId, {
      authorId: user.id,
      title: title.trim(),
      scope,
      versions: { create: { status: 'DRAFT', doc: doc as unknown as Prisma.InputJsonValue } },
    });
    return { id: lesson.id };
  }

  async get(user: PublicUser, id: string) {
    const lesson = await this.own(user, id);
    const draft = await this.draftOf(id);
    const published = lesson.publishedVersionId
      ? await this.prisma.lessonVersion.findUnique({ where: { id: lesson.publishedVersionId } })
      : null;
    return {
      id: lesson.id,
      topicId: lesson.topicId,
      title: lesson.title,
      scope: lesson.scope,
      draft: { rev: draft.rev, doc: draft.doc },
      published: published ? { rev: published.rev, at: published.publishedAt } : null,
      /** Qoralamada nashr qilinmagan o'zgarish bormi */
      dirty: !published || published.rev !== draft.rev,
    };
  }

  async saveDraft(user: PublicUser, id: string, rev: number, title: string | undefined, input: unknown) {
    await this.own(user, id);
    const parsed = parseDoc(input);
    if (!parsed.ok) throw this.invalid(parsed.issues);
    const draft = await this.draftOf(id);
    // Optimistic lock: faqat mijoz ko'rgan rev bilan yoziladi
    const res = await this.prisma.lessonVersion.updateMany({
      where: { id: draft.id, rev },
      data: { doc: parsed.doc as unknown as Prisma.InputJsonValue, rev: { increment: 1 } },
    });
    if (res.count === 0) {
      throw new ConflictException({ message: "Dars boshqa joyda o'zgartirilgan. Sahifani yangilang.", currentRev: draft.rev });
    }
    await this.prisma.lesson.update({ where: { id }, data: title ? { title: title.trim() } : { updatedAt: new Date() } });
    return { rev: rev + 1 };
  }

  async publish(user: PublicUser, id: string, grammarRegistryVersion?: string) {
    const lesson = await this.own(user, id);
    const draft = await this.draftOf(id);
    const parsed = parseDoc(draft.doc);
    if (!parsed.ok) throw this.invalid(parsed.issues);
    const issues = publishIssues(parsed.doc);
    // Media: asset DB'da bormi, turi mosmi, fayl diskda bormi (publishIssues sof/sinxron bo'lib qoladi)
    const refs = collectMediaRefs(parsed.doc);
    if (refs.length) {
      const { assets, files } = await this.assets.inspect(refs.map((r) => r.assetId));
      issues.push(...mediaIssues(refs, assets, files));
    }
    // Grammatika: faqat serverning o'z reyestriga tayanadi (hujjatdagi ID dan boshqa narsaga ishonilmaydi)
    const grefs = collectGrammarRefs(parsed.doc);
    if (grefs.length) {
      const registry = await this.grammar.require(); // yaroqsiz bo'lsa 503: xavfsiz rad etish
      // DB (release) rejimida reyestr YAGONA manba (serverning o'zi): client static fayl versiyasi bilan drift bo'lishi mumkin emas
      const drift = this.grammar.source === 'release' ? null : registryVersionIssue(grammarRegistryVersion, registry);
      if (drift) throw new ConflictException({ message: drift, code: 'GRAMMAR_REGISTRY_MISMATCH', serverVersion: registry.version });
      issues.push(...grammarIssues(grefs, registry));
    }
    if (issues.length) throw this.invalid(issues);

    return this.prisma.$transaction(async (tx) => {
      if (lesson.publishedVersionId) {
        const cur = await tx.lessonVersion.findUnique({ where: { id: lesson.publishedVersionId } });
        if (cur && cur.rev === draft.rev) return { rev: cur.rev, unchanged: true };
      }
      const version = await tx.lessonVersion.create({
        data: { lessonId: id, status: 'PUBLISHED', rev: draft.rev, doc: draft.doc as Prisma.InputJsonValue, publishedAt: new Date() },
      });
      await tx.lesson.update({ where: { id }, data: { publishedVersionId: version.id } });
      return { rev: version.rev, unchanged: false };
    });
  }

  async unpublish(user: PublicUser, id: string) {
    await this.own(user, id);
    await this.prisma.lesson.update({ where: { id }, data: { publishedVersionId: null } });
    return { ok: true };
  }

  async duplicate(user: PublicUser, id: string, title?: string, topicId?: string) {
    const src = await this.own(user, id);
    if (topicId && !(await this.prisma.topic.findUnique({ where: { id: topicId } }))) throw new NotFoundException('Mavzu topilmadi');
    const draft = await this.draftOf(id);
    const copy = await this.createInTopic(topicId ?? src.topicId, {
      authorId: user.id,
      title: (title ?? `${src.title} (nusxa)`).trim().slice(0, 120),
      // Nusxa manbaning doirasida qoladi (katalog huquqi yo'qolgan bo'lsa — sinf darsi)
      scope: src.scope === 'CATALOG' && (await this.canCatalog(user)) ? 'CATALOG' : 'CLASS',
      versions: { create: { status: 'DRAFT', doc: draft.doc as Prisma.InputJsonValue } },
    });
    return { id: copy.id };
  }

  /** O'quvchi faolligi bo'lmasa o'chiriladi; bo'lsa nashrdan olib tashlash tavsiya etiladi. */
  async remove(user: PublicUser, id: string) {
    await this.own(user, id);
    const used = await this.prisma.lessonProgress.count({ where: { version: { lessonId: id } } });
    if (used > 0) {
      throw new ConflictException("Bu darsni o'quvchilar boshlagan: o'chirib bo'lmaydi. Uni nashrdan oling.");
    }
    await this.prisma.lesson.delete({ where: { id } });
    return { ok: true };
  }

  // ───────────── Preview (o'quvchi ko'rinishi, saqlanmaydi) ─────────────

  async preview(user: PublicUser, id: string) {
    await this.own(user, id);
    const draft = await this.draftOf(id);
    const parsed = parseDoc(draft.doc);
    if (!parsed.ok) throw this.invalid(parsed.issues);
    const reg = await this.grammar.getRegistry();
    const resolve = reg ? (ruleId: string) => reg.resolveForPlayer(ruleId) : undefined;
    return { pages: parsed.doc.pages.map((p) => projectPage(p, resolve)) };
  }

  /** Javob tekshirish (saqlanmaydi). `source`: taqdimotda nashr versiyasi ko'rsatilgan bo'lsa — o'sha versiya bo'yicha. */
  async previewAnswer(user: PublicUser, id: string, blockId: string, payload: unknown, source: 'draft' | 'published' = 'draft') {
    const lesson = await this.own(user, id);
    const version =
      source === 'published' && lesson.publishedVersionId
        ? await this.prisma.lessonVersion.findUniqueOrThrow({ where: { id: lesson.publishedVersionId } })
        : await this.draftOf(id);
    const parsed = parseDoc(version.doc);
    if (!parsed.ok) throw this.invalid(parsed.issues);
    const block = (parsed.doc as LessonDoc).pages.flatMap((p) => p.blocks).find((b) => b.id === blockId);
    if (!block || !isInteractive(block)) throw new NotFoundException('Savol bloki topilmadi');
    const result = checkAnswer(block, payload);
    if (!result) throw new UnprocessableEntityException("Javob formati noto'g'ri");
    return result;
  }

  // ───────────── Ko'rinish doirasi ─────────────

  async setScope(user: PublicUser, id: string, scope: LessonScope) {
    await this.own(user, id);
    if (!(await this.canCatalog(user))) throw new ForbiddenException("Izlan katalogini boshqarish huquqi yo'q");
    await this.prisma.lesson.update({ where: { id }, data: { scope } });
    return { ok: true, scope };
  }

  // ───────────── Taqdimot (sinfda dars o'tish) va doska ─────────────

  /**
   * Ustoz darsni sinfda ko'rsatadi: hamma sahifalar ochiq (gating yo'q), o'quvchi ko'rinishidagi bloklar (javoblar yo'q),
   * alohida — ustoz eslatmalari va saqlangan doska yozuvlari. Manba: nashr bo'lsa nashr (o'quvchilar ko'rgani), aks holda qoralama.
   */
  async present(user: PublicUser, id: string, want?: 'draft' | 'published') {
    const lesson = await this.own(user, id);
    const usePublished = want !== 'draft' && !!lesson.publishedVersionId;
    const version = usePublished
      ? await this.prisma.lessonVersion.findUniqueOrThrow({ where: { id: lesson.publishedVersionId! } })
      : await this.draftOf(id);
    const parsed = parseDoc(version.doc);
    if (!parsed.ok) throw this.invalid(parsed.issues);
    const reg = await this.grammar.getRegistry();
    const resolve = reg ? (ruleId: string) => reg.resolveForPlayer(ruleId) : undefined;
    const draft = usePublished ? await this.draftOf(id) : version;
    return {
      id: lesson.id,
      title: lesson.title,
      topicId: lesson.topicId,
      source: usePublished ? 'published' : 'draft',
      hasPublished: !!lesson.publishedVersionId,
      /** Qoralamada nashr qilinmagan o'zgarish bor (taqdimot nashrni ko'rsatyapti) */
      draftAhead: usePublished && draft.rev !== version.rev,
      pages: parsed.doc.pages.map((p) => projectPage(p, resolve)),
      notes: Object.fromEntries(parsed.doc.pages.map((p) => [p.id, p.notes])),
      board: await this.board(user, id),
    };
  }

  /** Ustozning shu darsdagi doska yozuvlari: { [pageId]: strokes }. */
  async board(user: PublicUser, id: string): Promise<Record<string, unknown>> {
    await this.own(user, id);
    const rows = await this.prisma.lessonAnnotation.findMany({ where: { lessonId: id, authorId: user.id } });
    return Object.fromEntries(rows.map((r) => [r.pageId, r.strokes]));
  }

  /** Bitta sahifa yozuvini saqlaydi (to'liq almashtiradi). Bo'sh ro'yxat — yozuv o'chiriladi. */
  async saveBoard(user: PublicUser, id: string, pageId: string, input: unknown) {
    await this.own(user, id);
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(pageId)) throw new NotFoundException('Sahifa topilmadi');
    const parsed = parseStrokes(input);
    if (!parsed.ok) throw new UnprocessableEntityException(parsed.message);
    const key = { lessonId_authorId_pageId: { lessonId: id, authorId: user.id, pageId } };
    if (parsed.strokes.length === 0) {
      await this.prisma.lessonAnnotation.deleteMany({ where: { lessonId: id, authorId: user.id, pageId } });
      return { ok: true, strokes: 0 };
    }
    const strokes = parsed.strokes as unknown as Prisma.InputJsonValue;
    await this.prisma.lessonAnnotation.upsert({ where: key, create: { lessonId: id, authorId: user.id, pageId, strokes }, update: { strokes } });
    return { ok: true, strokes: parsed.strokes.length };
  }

  // ───────────── Izlan kutubxonasi: tayyor darslardan nusxa ─────────────

  /** Nashr qilingan katalog darslari (Izlan rasmiy dasturi), dastur tartibida. */
  async library() {
    const rows = await this.prisma.lesson.findMany({
      where: { scope: 'CATALOG', publishedVersionId: { not: null } },
      include: { published: { select: { doc: true } }, topic: { include: { level: { include: { direction: true } } } } },
    });
    rows.sort(
      (a, b) =>
        a.topic.level.direction.sortOrder - b.topic.level.direction.sortOrder ||
        a.topic.level.ord - b.topic.level.ord ||
        a.topic.ord - b.topic.ord ||
        a.sortOrder - b.sortOrder ||
        a.title.localeCompare(b.title),
    );
    return {
      lessons: rows.map((l) => {
        const parsed = l.published ? parseDoc(l.published.doc) : null;
        return {
          id: l.id,
          title: l.title,
          pages: parsed?.ok ? parsed.doc.pages.length : 0,
          topic: { id: l.topic.id, title: l.topic.title, ord: l.topic.ord, levelCode: l.topic.level.code, directionId: l.topic.level.directionId, directionTitle: l.topic.level.direction.title },
        };
      }),
    };
  }

  /** Katalog darsining NASHR versiyasidan ustozga o'z (sinf) darsi sifatida nusxa: keyin erkin o'zgartiradi. */
  async copyFromLibrary(user: PublicUser, id: string, topicId?: string) {
    const src = await this.prisma.lesson.findUnique({ where: { id }, include: { published: true } });
    if (!src || src.scope !== 'CATALOG' || !src.published) throw new NotFoundException('Dars topilmadi');
    if (topicId && !(await this.prisma.topic.findUnique({ where: { id: topicId } }))) throw new NotFoundException('Mavzu topilmadi');
    const copy = await this.createInTopic(topicId ?? src.topicId, {
      authorId: user.id,
      title: src.title.slice(0, 120),
      scope: 'CLASS',
      copiedFromId: src.id,
      versions: { create: { status: 'DRAFT', doc: src.published.doc as Prisma.InputJsonValue } },
    });
    return { id: copy.id };
  }
}
