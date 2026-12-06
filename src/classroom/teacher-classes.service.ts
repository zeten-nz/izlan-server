import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PublicUser } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { parseDoc } from '../lessons/doc.schema';
import { generateJoinCode, normalizeHelpLink } from './access';

const OPEN_STATUSES = ['OPEN'] as const;

/** Ustoz: o'z sinflarini boshqaradi (yaratish, kod, a'zolar, darslar). ADMIN — hammasini ko'radi. */
@Injectable()
export class TeacherClassesService {
  constructor(private readonly prisma: PrismaService) {}

  private async own(user: PublicUser, id: string) {
    const c = await this.prisma.classroom.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Sinf topilmadi');
    if (c.teacherId !== user.id && user.role !== 'ADMIN') throw new ForbiddenException('Bu sinf sizniki emas');
    return c;
  }

  private helpLink(input: string | undefined): string | undefined {
    if (input === undefined) return undefined;
    const v = normalizeHelpLink(input);
    if (v === null) throw new BadRequestException({ message: "Havola https:// bilan boshlanishi kerak", errors: { helpLink: "Havola https:// bilan boshlanishi kerak" } });
    return v;
  }

  async list(user: PublicUser) {
    const rows = await this.prisma.classroom.findMany({
      where: user.role === 'ADMIN' ? {} : { teacherId: user.id },
      orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'desc' }],
      include: { _count: { select: { members: true, lessons: true } } },
    });
    const open = rows.length
      ? await this.prisma.lessonQuestion.groupBy({
          by: ['classroomId'],
          where: { classroomId: { in: rows.map((r) => r.id) }, status: { in: [...OPEN_STATUSES] } },
          _count: { _all: true },
        })
      : [];
    const openBy = new Map(open.map((o) => [o.classroomId, o._count._all]));
    return {
      classes: rows.map((c) => ({
        id: c.id,
        name: c.name,
        joinCode: c.joinCode,
        room: c.room,
        archived: !!c.archivedAt,
        members: c._count.members,
        lessons: c._count.lessons,
        openQuestions: openBy.get(c.id) ?? 0,
      })),
    };
  }

  async create(user: PublicUser, input: { name: string; room?: string; helpLink?: string }) {
    const helpLink = this.helpLink(input.helpLink) ?? '';
    // Kod to'qnashuvi juda kam (31^6), baribir unique xatosida qayta uriniladi
    for (let i = 0; i < 5; i++) {
      try {
        const c = await this.prisma.classroom.create({
          data: { teacherId: user.id, name: input.name.trim(), room: (input.room ?? '').trim(), helpLink, joinCode: generateJoinCode(randomBytes) },
        });
        return { id: c.id, joinCode: c.joinCode };
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      }
    }
    throw new ConflictException("Kod yaratib bo'lmadi, qayta urinib ko'ring");
  }

  async update(user: PublicUser, id: string, input: { name?: string; room?: string; helpLink?: string }) {
    await this.own(user, id);
    const helpLink = this.helpLink(input.helpLink);
    await this.prisma.classroom.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.room !== undefined ? { room: input.room.trim() } : {}),
        ...(helpLink !== undefined ? { helpLink } : {}),
      },
    });
    return { ok: true };
  }

  async setArchived(user: PublicUser, id: string, archived: boolean) {
    await this.own(user, id);
    await this.prisma.classroom.update({ where: { id }, data: { archivedAt: archived ? new Date() : null } });
    return { ok: true };
  }

  /** Yangi kod: eski kod bilan endi qo'shilib bo'lmaydi (a'zolar qoladi). */
  async regenerateCode(user: PublicUser, id: string) {
    await this.own(user, id);
    for (let i = 0; i < 5; i++) {
      try {
        const c = await this.prisma.classroom.update({ where: { id }, data: { joinCode: generateJoinCode(randomBytes) } });
        return { joinCode: c.joinCode };
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      }
    }
    throw new ConflictException("Kod yaratib bo'lmadi, qayta urinib ko'ring");
  }

  /** Sinf sahifasi: a'zolar (har biri nechta sinf darsini tugatgan), darslar (nechta o'quvchi tugatgan), savollar soni. */
  async get(user: PublicUser, id: string) {
    const c = await this.own(user, id);
    const [members, links] = await Promise.all([
      this.prisma.classroomMember.findMany({
        where: { classroomId: id },
        orderBy: { joinedAt: 'asc' },
        include: { user: { select: { id: true, firstName: true, lastName: true, username: true } } },
      }),
      this.prisma.classroomLesson.findMany({
        where: { classroomId: id },
        orderBy: [{ sortOrder: 'asc' }, { addedAt: 'asc' }],
        include: { lesson: { include: { published: { select: { doc: true } }, topic: { include: { level: true } } } } },
      }),
    ]);
    const lessonIds = links.map((l) => l.lessonId);
    const memberIds = members.map((m) => m.userId);
    const done =
      lessonIds.length && memberIds.length
        ? await this.prisma.lessonProgress.findMany({
            where: { userId: { in: memberIds }, completedAt: { not: null }, version: { lessonId: { in: lessonIds } } },
            select: { userId: true, version: { select: { lessonId: true } } },
          })
        : [];
    // (o'quvchi, dars) juftligi bir marta sanaladi (bir nechta versiyada tugatgan bo'lishi mumkin)
    const pairs = new Set(done.map((d) => `${d.userId}:${d.version.lessonId}`));
    const perMember = new Map<string, number>();
    const perLesson = new Map<string, number>();
    for (const p of pairs) {
      const [u, l] = p.split(':');
      perMember.set(u, (perMember.get(u) ?? 0) + 1);
      perLesson.set(l, (perLesson.get(l) ?? 0) + 1);
    }
    const openQuestions = await this.prisma.lessonQuestion.count({ where: { classroomId: id, status: 'OPEN' } });
    return {
      id: c.id,
      name: c.name,
      joinCode: c.joinCode,
      room: c.room,
      helpLink: c.helpLink,
      archived: !!c.archivedAt,
      openQuestions,
      members: members.map((m) => ({
        id: m.user.id,
        name: `${m.user.firstName} ${m.user.lastName}`.trim(),
        username: m.user.username,
        joinedAt: m.joinedAt,
        completedLessons: perMember.get(m.userId) ?? 0,
      })),
      lessons: links.map((l) => {
        const parsed = l.lesson.published ? parseDoc(l.lesson.published.doc) : null;
        return {
          id: l.lesson.id,
          title: l.lesson.title,
          published: !!l.lesson.publishedVersionId,
          pages: parsed?.ok ? parsed.doc.pages.length : 0,
          levelCode: l.lesson.topic.level.code,
          topicTitle: l.lesson.topic.title,
          completedBy: perLesson.get(l.lessonId) ?? 0,
        };
      }),
    };
  }

  async removeMember(user: PublicUser, id: string, memberUserId: string) {
    await this.own(user, id);
    await this.prisma.classroomMember.deleteMany({ where: { classroomId: id, userId: memberUserId } });
    return { ok: true };
  }

  /** Sinfga faqat ustozning O'Z darsi biriktiriladi (ADMIN — istalgan). Qoralama ham mumkin: o'quvchi nashrdan keyin ko'radi. */
  async addLesson(user: PublicUser, id: string, lessonId: string) {
    await this.own(user, id);
    const lesson = await this.prisma.lesson.findUnique({ where: { id: lessonId } });
    if (!lesson) throw new NotFoundException('Dars topilmadi');
    if (lesson.authorId !== user.id && user.role !== 'ADMIN') throw new ForbiddenException("Faqat o'z darsingizni biriktira olasiz");
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Classroom" WHERE id = ${id} FOR UPDATE`;
      const exists = await tx.classroomLesson.findUnique({ where: { classroomId_lessonId: { classroomId: id, lessonId } } });
      if (exists) return { ok: true, already: true };
      const last = await tx.classroomLesson.aggregate({ where: { classroomId: id }, _max: { sortOrder: true } });
      await tx.classroomLesson.create({ data: { classroomId: id, lessonId, sortOrder: (last._max.sortOrder ?? 0) + 100 } });
      return { ok: true, already: false };
    });
  }

  async removeLesson(user: PublicUser, id: string, lessonId: string) {
    await this.own(user, id);
    await this.prisma.classroomLesson.deleteMany({ where: { classroomId: id, lessonId } });
    return { ok: true };
  }

  /** Darsni ro'yxatda bir pog'ona yuqoriga/pastga suradi (qo'shni bilan sortOrder almashadi). */
  async moveLesson(user: PublicUser, id: string, lessonId: string, dir: 'up' | 'down') {
    await this.own(user, id);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Classroom" WHERE id = ${id} FOR UPDATE`;
      const rows = await tx.classroomLesson.findMany({ where: { classroomId: id }, orderBy: [{ sortOrder: 'asc' }, { addedAt: 'asc' }] });
      const i = rows.findIndex((r) => r.lessonId === lessonId);
      const j = dir === 'up' ? i - 1 : i + 1;
      if (i < 0 || j < 0 || j >= rows.length) return { ok: true };
      // Avval tartibni 100 oraliq bilan qayta yozamiz (tenglik bo'lsa ham aniq natija), keyin almashtiramiz
      const order = rows.map((r) => r.id);
      [order[i], order[j]] = [order[j], order[i]];
      for (let k = 0; k < order.length; k++) await tx.classroomLesson.update({ where: { id: order[k] }, data: { sortOrder: (k + 1) * 100 } });
      return { ok: true };
    });
  }
}
