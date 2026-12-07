import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hashPassword } from '../auth/crypto.util';
import type { AccountFieldsDto } from '../auth/dto';
import { summarizeIncomes, tashkentMonthOf, tashkentMonthRange } from '../billing/billing.rules';
import { PrismaService } from '../prisma/prisma.service';

/** Ustoz kamida shu yoshda bo'lishi kerak */
const TEACHER_MIN_AGE = 18;

const fail = (status: HttpStatus, errors: Record<string, string>) =>
  new HttpException({ message: Object.values(errors)[0], errors }, status);

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  async createTeacher(dto: AccountFieldsDto) {
    if (dto.password !== dto.confirmPassword) throw fail(HttpStatus.BAD_REQUEST, { confirmPassword: 'Parollar mos kelmadi' });
    if (dto.birthYear > new Date().getFullYear() - TEACHER_MIN_AGE) {
      throw fail(HttpStatus.BAD_REQUEST, { birthYear: `Ustoz kamida ${TEACHER_MIN_AGE} yoshda bo'lishi kerak` });
    }
    const [byEmail, byUsername] = await Promise.all([
      this.prisma.user.findUnique({ where: { email: dto.email }, select: { id: true } }),
      this.prisma.user.findUnique({ where: { username: dto.username }, select: { id: true } }),
    ]);
    const taken: Record<string, string> = {};
    if (byEmail) taken.email = 'Bu email bilan hisob allaqachon bor';
    if (byUsername) taken.username = 'Bu username band';
    if (Object.keys(taken).length) throw fail(HttpStatus.CONFLICT, taken);

    try {
      const user = await this.prisma.user.create({
        data: {
          email: dto.email,
          username: dto.username,
          firstName: dto.firstName,
          lastName: dto.lastName,
          birthYear: dto.birthYear,
          passwordHash: await hashPassword(dto.password),
          role: 'TEACHER',
          emailVerifiedAt: new Date(),
        },
      });
      return { teacher: { id: user.id, username: user.username, email: user.email, firstName: user.firstName, lastName: user.lastName } };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw fail(HttpStatus.CONFLICT, { username: 'Bu username yoki email band' });
      }
      throw e;
    }
  }

  /**
   * Admin bosh sahifasi (U5.1): faqat count/sum so'rovlari, yozuv yo'q.
   *  - activeThisWeek: oxirgi 7 kunda o'rganish izi bor o'quvchilar (javob, dars ochish, XP, mavzu testi)
   *  - month: joriy oy (Toshkent) kirimlari — balansga yozilgan summa va soni
   */
  async stats(now = new Date()) {
    const since = new Date(now.getTime() - 7 * 86_400_000);
    const month = tashkentMonthOf(now);
    const range = tashkentMonthRange(month)!;
    const ids = (rows: { userId: string }[]) => rows.map((r) => r.userId);
    const [students, newStudents, teachers, attempts, progress, xp, quizzes, incomes, pendingTopups, reviewIncomes, grammarReview, openQuestions] = await Promise.all([
      this.prisma.user.count({ where: { role: 'STUDENT' } }),
      this.prisma.user.count({ where: { role: 'STUDENT', createdAt: { gte: since } } }),
      this.prisma.user.count({ where: { role: 'TEACHER' } }),
      this.prisma.lessonBlockAttempt.findMany({ where: { updatedAt: { gte: since } }, distinct: ['userId'], select: { userId: true } }),
      this.prisma.lessonProgress.findMany({ where: { startedAt: { gte: since } }, distinct: ['userId'], select: { userId: true } }),
      this.prisma.xpLedger.findMany({ where: { createdAt: { gte: since } }, distinct: ['userId'], select: { userId: true } }),
      this.prisma.quizAttempt.findMany({ where: { createdAt: { gte: since } }, distinct: ['userId'], select: { userId: true } }),
      this.prisma.bankIncome.findMany({ where: { receivedAt: { gte: range.from, lt: range.to } }, select: { amount: true, status: true, receivedAt: true, creditedAmount: true } }),
      this.prisma.topupRequest.count({ where: { status: 'PENDING', expiresAt: { gt: now } } }),
      this.prisma.bankIncome.count({ where: { status: 'REVIEW' } }),
      this.prisma.grammarRevision.count({ where: { status: 'IN_REVIEW' } }),
      this.prisma.lessonQuestion.count({ where: { status: 'OPEN' } }),
    ]);
    const activeIds = [...new Set([...ids(attempts), ...ids(progress), ...ids(xp), ...ids(quizzes)])];
    const activeThisWeek = activeIds.length ? await this.prisma.user.count({ where: { id: { in: activeIds }, role: 'STUDENT' } }) : 0;
    const sum = summarizeIncomes(incomes);
    return {
      students,
      newStudentsThisWeek: newStudents,
      activeThisWeek,
      teachers,
      month: { month, creditedCount: sum.credited.count, creditedSum: sum.credited.sum },
      pendingTopups,
      reviewIncomes,
      grammarInReview: grammarReview,
      openQuestions,
    };
  }

  /** Ustozlar ro'yxati (U5.2, Q4 = A): faqat ko'rish. Parol/sessiya ma'lumoti qaytarilmaydi. */
  async teachers() {
    const rows = await this.prisma.user.findMany({
      where: { role: 'TEACHER' },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        username: true,
        email: true,
        firstName: true,
        lastName: true,
        createdAt: true,
        _count: { select: { teachingClasses: true, lessons: true } },
      },
    });
    return {
      teachers: rows.map(({ _count, ...t }) => ({ ...t, classes: _count.teachingClasses, lessons: _count.lessons })),
    };
  }
}
