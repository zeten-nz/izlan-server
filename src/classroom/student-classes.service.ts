import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { parseDoc } from '../lessons/doc.schema';
import { JOIN_CODE_LEN, normalizeJoinCode } from './access';

/** O'quvchi: ustoz sinfiga kod bilan qo'shiladi va ustoz biriktirgan (nashr qilingan) darslarni ko'radi. */
@Injectable()
export class StudentClassesService {
  constructor(private readonly prisma: PrismaService) {}

  async join(userId: string, rawCode: string) {
    const code = normalizeJoinCode(rawCode);
    // Kod mavjud emas / arxivlangan — bir xil javob (kodlar ro'yxatini taxmin qilish foydasiz bo'lsin)
    const notFound = () => new NotFoundException({ message: "Bunday kod topilmadi. Ustozingizdan kodni qayta so'rang", errors: { code: 'Kod topilmadi' } });
    if (code.length !== JOIN_CODE_LEN) throw notFound();
    const c = await this.prisma.classroom.findUnique({ where: { joinCode: code } });
    if (!c || c.archivedAt) throw notFound();
    const member = await this.prisma.classroomMember.findUnique({ where: { classroomId_userId: { classroomId: c.id, userId } } });
    if (member) return { id: c.id, name: c.name, already: true };
    await this.assertCanJoin(userId);
    try {
      await this.prisma.classroomMember.create({ data: { classroomId: c.id, userId } });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      return { id: c.id, name: c.name, already: true };
    }
    return { id: c.id, name: c.name, already: false };
  }

  async leave(userId: string, classId: string) {
    const r = await this.prisma.classroomMember.deleteMany({ where: { classroomId: classId, userId } });
    if (r.count === 0) throw new NotFoundException('Sinf topilmadi');
    return { ok: true };
  }

  private async load(userId: string, classIds?: string[]) {
    const memberships = await this.prisma.classroomMember.findMany({
      where: { userId, ...(classIds ? { classroomId: { in: classIds } } : {}) },
      orderBy: { joinedAt: 'asc' },
      include: {
        classroom: {
          include: {
            teacher: { select: { firstName: true, lastName: true } },
            lessons: {
              where: { lesson: { publishedVersionId: { not: null } } },
              orderBy: [{ sortOrder: 'asc' }, { addedAt: 'asc' }],
              include: { lesson: { select: { id: true, title: true, published: { select: { doc: true } } } } },
            },
          },
        },
      },
    });
    const lessonIds = [...new Set(memberships.flatMap((m) => m.classroom.lessons.map((l) => l.lessonId)))];
    const done = lessonIds.length
      ? await this.prisma.lessonProgress.findMany({
          where: { userId, completedAt: { not: null }, version: { lessonId: { in: lessonIds } } },
          select: { version: { select: { lessonId: true } } },
        })
      : [];
    const doneIds = new Set(done.map((d) => d.version.lessonId));
    const unread = await this.prisma.lessonQuestion.groupBy({
      by: ['classroomId'],
      where: { studentId: userId, replyText: { not: null }, studentSeenAt: null },
      _count: { _all: true },
    });
    const unreadBy = new Map(unread.map((u) => [u.classroomId, u._count._all]));
    return memberships.map((m) => {
      const c = m.classroom;
      const lessons = c.lessons.map((l) => {
        const parsed = l.lesson.published ? parseDoc(l.lesson.published.doc) : null;
        return { id: l.lesson.id, title: l.lesson.title, pages: parsed?.ok ? parsed.doc.pages.length : 0, completed: doneIds.has(l.lesson.id) };
      });
      return {
        id: c.id,
        name: c.name,
        teacherName: `${c.teacher.firstName} ${c.teacher.lastName}`.trim(),
        room: c.room,
        helpLink: c.helpLink,
        archived: !!c.archivedAt,
        joinedAt: m.joinedAt,
        lessons,
        completedLessons: lessons.filter((l) => l.completed).length,
        unreadReplies: unreadBy.get(c.id) ?? 0,
      };
    });
  }

  async list(userId: string) {
    return { classes: await this.load(userId) };
  }

  async get(userId: string, classId: string) {
    const [c] = await this.load(userId, [classId]);
    if (!c) throw new NotFoundException('Sinf topilmadi');
    return c;
  }

  /** Bitta o'quvchi juda ko'p sinfga yozilib, ro'yxatni to'ldirib yubormasin. */
  static readonly MAX_CLASSES = 20;

  async assertCanJoin(userId: string) {
    const n = await this.prisma.classroomMember.count({ where: { userId } });
    if (n >= StudentClassesService.MAX_CLASSES) throw new ConflictException(`Ko'pi bilan ${StudentClassesService.MAX_CLASSES} ta sinfga qo'shilish mumkin`);
  }
}
