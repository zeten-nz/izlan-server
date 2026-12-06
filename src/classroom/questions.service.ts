import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type { LessonQuestionKind, LessonQuestionStatus, Prisma } from '@prisma/client';
import type { PublicUser } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { StudentLessonsService } from '../lessons/student-lessons.service';

/** Bitta (o'quvchi, dars sahifasi) uchun bir vaqtda ochiq savollar chegarasi va kunlik chegara: spam bo'lmasin. */
export const QUESTION_LIMITS = { openPerPage: 3, perDay: 30 } as const;

/**
 * "Tushunmadim" savollari. Chat emas: o'quvchi savol yuboradi, ustoz bitta javob yozadi (keyin tahrirlashi mumkin),
 * o'quvchi "tushundim" deb yopadi. Faqat matn; hamma yozuv saqlanadi (o'chirilmaydi).
 */
@Injectable()
export class QuestionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lessons: StudentLessonsService,
  ) {}

  // ───────────── O'quvchi ─────────────

  async ask(userId: string, lessonId: string, input: { pageId: string; kind: LessonQuestionKind; text?: string }) {
    // Kirish: dars SINF orqali ochiq bo'lishi va sahifa o'quvchiga ochiq (gating) bo'lishi shart
    const ctx = await this.lessons.questionContext(userId, lessonId, input.pageId);
    if (!ctx.classroom) throw new ForbiddenException("Savol faqat ustozingiz sinfidagi darslardan yuboriladi");
    if (ctx.classroom.archived) throw new ConflictException('Bu sinf arxivlangan: savol yuborib bo\'lmaydi');
    const text = (input.text ?? '').trim();

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [openHere, today] = await Promise.all([
      this.prisma.lessonQuestion.count({ where: { studentId: userId, lessonId, pageId: input.pageId, status: 'OPEN' } }),
      this.prisma.lessonQuestion.count({ where: { studentId: userId, createdAt: { gte: since } } }),
    ]);
    if (openHere >= QUESTION_LIMITS.openPerPage) {
      throw new ConflictException('Bu sahifada javobsiz savollaringiz yetarli. Ustoz javobini kuting');
    }
    if (today >= QUESTION_LIMITS.perDay) throw new ConflictException("Bugungi savollar chegarasiga yetdingiz. Ertaga yozing");

    const q = await this.prisma.lessonQuestion.create({
      data: {
        classroomId: ctx.classroom.classroomId,
        studentId: userId,
        lessonId,
        versionId: ctx.versionId,
        pageId: input.pageId,
        pageIndex: ctx.pageIndex,
        pageTitle: ctx.pageTitle,
        lessonTitle: ctx.lessonTitle,
        kind: input.kind,
        text,
      },
    });
    return { id: q.id, status: q.status, createdAt: q.createdAt };
  }

  private studentView(q: Prisma.LessonQuestionGetPayload<{ include: { classroom: { select: { name: true; room: true; helpLink: true; teacher: { select: { firstName: true; lastName: true } } } } } }>) {
    return {
      id: q.id,
      lessonId: q.lessonId,
      lessonTitle: q.lessonTitle,
      pageId: q.pageId,
      pageIndex: q.pageIndex,
      pageTitle: q.pageTitle,
      kind: q.kind,
      text: q.text,
      status: q.status,
      createdAt: q.createdAt,
      reply: q.replyText ? { text: q.replyText, at: q.replyAt } : null,
      unread: !!q.replyText && !q.studentSeenAt,
      classroom: {
        name: q.classroom.name,
        teacherName: `${q.classroom.teacher.firstName} ${q.classroom.teacher.lastName}`.trim(),
        room: q.classroom.room,
        helpLink: q.classroom.helpLink,
      },
    };
  }

  private static readonly STUDENT_INCLUDE = {
    classroom: { select: { name: true, room: true, helpLink: true, teacher: { select: { firstName: true, lastName: true } } } },
  } as const;

  async mine(userId: string, lessonId?: string) {
    const rows = await this.prisma.lessonQuestion.findMany({
      where: { studentId: userId, ...(lessonId ? { lessonId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: QuestionsService.STUDENT_INCLUDE,
    });
    return { questions: rows.map((q) => this.studentView(q)) };
  }

  async unreadCount(userId: string) {
    const n = await this.prisma.lessonQuestion.count({ where: { studentId: userId, replyText: { not: null }, studentSeenAt: null } });
    return { unread: n };
  }

  /** O'quvchi javoblarni ko'rdi (ro'yxat sahifasi ochilganda). */
  async markSeen(userId: string, ids?: string[]) {
    await this.prisma.lessonQuestion.updateMany({
      where: { studentId: userId, replyText: { not: null }, studentSeenAt: null, ...(ids?.length ? { id: { in: ids } } : {}) },
      data: { studentSeenAt: new Date() },
    });
    return { ok: true };
  }

  /** "Tushundim": savol yopiladi. */
  async resolveByStudent(userId: string, id: string) {
    const q = await this.prisma.lessonQuestion.findUnique({ where: { id } });
    if (!q || q.studentId !== userId) throw new NotFoundException('Savol topilmadi');
    await this.prisma.lessonQuestion.update({ where: { id }, data: { status: 'RESOLVED', studentSeenAt: q.studentSeenAt ?? new Date() } });
    return { ok: true };
  }

  // ───────────── Ustoz ─────────────

  private async ownQuestion(user: PublicUser, id: string) {
    const q = await this.prisma.lessonQuestion.findUnique({ where: { id }, include: { classroom: { select: { teacherId: true } } } });
    if (!q) throw new NotFoundException('Savol topilmadi');
    if (q.classroom.teacherId !== user.id && user.role !== 'ADMIN') throw new ForbiddenException('Bu savol sizga emas');
    return q;
  }

  /**
   * Ustoz qutisi. `groups` — (dars, sahifa) bo'yicha ochiq savollar soni: "4-sahifada 12 o'quvchi tushunmadi".
   * Filtr: sinf va holat (open = javobsiz, answered = javob berilgan, resolved = yopilgan, all).
   */
  async inbox(user: PublicUser, filter: { classId?: string; status?: string }) {
    // "all" — filtrsiz (null); noma'lum qiymat — standart "open"
    const statusMap: Record<string, LessonQuestionStatus[] | null> = {
      open: ['OPEN'],
      answered: ['ANSWERED'],
      resolved: ['RESOLVED'],
      all: null,
    };
    const key = filter.status && Object.hasOwn(statusMap, filter.status) ? filter.status : 'open';
    const statuses = statusMap[key];
    const classWhere: Prisma.ClassroomWhereInput = user.role === 'ADMIN' ? {} : { teacherId: user.id };
    const where: Prisma.LessonQuestionWhereInput = {
      classroom: classWhere,
      ...(filter.classId ? { classroomId: filter.classId } : {}),
      ...(statuses ? { status: { in: statuses } } : {}),
    };
    const rows = await this.prisma.lessonQuestion.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 300,
      include: {
        student: { select: { firstName: true, lastName: true, username: true } },
        classroom: { select: { id: true, name: true, room: true, helpLink: true } },
      },
    });
    const groupsMap = new Map<string, { lessonId: string; lessonTitle: string; pageId: string; pageIndex: number; pageTitle: string; count: number; students: Set<string> }>();
    for (const q of rows) {
      if (q.status !== 'OPEN') continue;
      const key = `${q.lessonId}:${q.pageId}`;
      const g = groupsMap.get(key) ?? { lessonId: q.lessonId, lessonTitle: q.lessonTitle, pageId: q.pageId, pageIndex: q.pageIndex, pageTitle: q.pageTitle, count: 0, students: new Set<string>() };
      g.count++;
      g.students.add(q.studentId);
      groupsMap.set(key, g);
    }
    const groups = [...groupsMap.values()]
      .map((g) => ({ ...g, students: g.students.size }))
      .sort((a, b) => b.students - a.students || b.count - a.count);
    return {
      groups,
      questions: rows.map((q) => ({
        id: q.id,
        lessonId: q.lessonId,
        lessonTitle: q.lessonTitle,
        pageId: q.pageId,
        pageIndex: q.pageIndex,
        pageTitle: q.pageTitle,
        kind: q.kind,
        text: q.text,
        status: q.status,
        createdAt: q.createdAt,
        reply: q.replyText ? { text: q.replyText, at: q.replyAt, seen: !!q.studentSeenAt } : null,
        student: { name: `${q.student.firstName} ${q.student.lastName}`.trim(), username: q.student.username },
        classroom: q.classroom,
      })),
    };
  }

  async openCount(user: PublicUser) {
    const n = await this.prisma.lessonQuestion.count({
      where: { status: 'OPEN', classroom: user.role === 'ADMIN' ? {} : { teacherId: user.id } },
    });
    return { open: n };
  }

  /** Javob yozish/tahrirlash. O'quvchida "yangi javob" belgisi qayta yonadi. */
  async reply(user: PublicUser, id: string, text: string) {
    await this.ownQuestion(user, id);
    const t = text.trim();
    if (!t) throw new UnprocessableEntityException('Javob yozing');
    await this.prisma.lessonQuestion.update({
      where: { id },
      data: { replyText: t, replyAt: new Date(), studentSeenAt: null, status: 'ANSWERED' },
    });
    return { ok: true };
  }

  /** Ustoz savolni javobsiz yopadi (masalan, darsda og'zaki tushuntirdi). */
  async resolveByTeacher(user: PublicUser, id: string) {
    await this.ownQuestion(user, id);
    await this.prisma.lessonQuestion.update({ where: { id }, data: { status: 'RESOLVED' } });
    return { ok: true };
  }

  /** Bir xil (dars, sahifa) dagi barcha ochiq savollarga bitta javob: "12 kishi tushunmadi" holati uchun. */
  async replyGroup(user: PublicUser, lessonId: string, pageId: string, text: string, classId?: string) {
    const t = text.trim();
    if (!t) throw new UnprocessableEntityException('Javob yozing');
    const where: Prisma.LessonQuestionWhereInput = {
      lessonId,
      pageId,
      status: 'OPEN',
      classroom: user.role === 'ADMIN' ? {} : { teacherId: user.id },
      ...(classId ? { classroomId: classId } : {}),
    };
    const r = await this.prisma.lessonQuestion.updateMany({ where, data: { replyText: t, replyAt: new Date(), studentSeenAt: null, status: 'ANSWERED' } });
    return { ok: true, updated: r.count };
  }
}
