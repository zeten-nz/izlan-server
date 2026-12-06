import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { dayKey } from '../xp/xp.engine';
import { competitionRanks, initialsOf, publicIdentity, weekStartKey } from './leaderboard.rules';

export type LeaderboardScope = 'week' | 'all';
type Row = { userId: string; xp: number; firstName: string; lastName: string; username: string; isPublic: boolean | null; showFullName: boolean | null };

export type LeaderboardEntry = { rank: number; name: string; initials: string; username: string | null; xp: number; isMe: boolean };
export type LeaderboardView = {
  scope: LeaderboardScope;
  weekStart: string | null;
  entries: LeaderboardEntry[];
  me: { rank: number | null; xp: number; name: string; initials: string };
  participants: number;
};

const TOP = 50;
const TTL_MS = 60_000;

/**
 * Reyting: faqat STUDENT, faqat XP > 0. Hafta — XpLedger EARN yozuvlari dushanbadan (Asia/Tashkent) beri;
 * umumiy — Wallet.totalXpEarned. Top-50 ro'yxati 60s keshlanadi; o'z o'rni har so'rovda hisoblanadi.
 * Maxfiylik — profil sahifasi qoidasi (leaderboard.rules publicIdentity): yopiq profil — taxallus.
 */
@Injectable()
export class LeaderboardService {
  private cache = new Map<string, { at: number; rows: Row[]; participants: number }>();

  constructor(private readonly prisma: PrismaService) {}

  async view(userId: string, scope: LeaderboardScope, now = new Date()): Promise<LeaderboardView> {
    const week = scope === 'week' ? weekStartKey(dayKey(now)) : null;
    const { rows, participants } = await this.top(scope, week, now.getTime());
    const ranks = competitionRanks(rows.map((r) => r.xp));
    const entries = rows.map((r, i) => this.entry(r, ranks[i], userId));

    const self = await this.prisma.user.findUnique({ where: { id: userId }, select: { firstName: true, lastName: true } });
    const myXp = await this.xpOf(userId, week);
    const mine = entries.find((e) => e.isMe);
    const rank = mine ? mine.rank : myXp > 0 ? (await this.countAbove(myXp, week)) + 1 : null;
    return {
      scope,
      weekStart: week,
      entries,
      participants,
      me: {
        rank,
        xp: myXp,
        // o'zi uchun — o'z ismi (faqat o'ziga qaytadi)
        name: self ? `${self.firstName} ${self.lastName}`.trim() : '',
        initials: self ? initialsOf(self.firstName, self.lastName) : 'I',
      },
    };
  }

  /**
   * Mehmon (kirmagan) uchun: top-10, `me` yo'q. Xuddi shu kesh va maxfiylik qoidasi — yopiq profil taxallus,
   * username faqat ochiq profilda.
   */
  async publicTop(scope: LeaderboardScope, now = new Date()) {
    const week = scope === 'week' ? weekStartKey(dayKey(now)) : null;
    const { rows, participants } = await this.top(scope, week, now.getTime());
    const top = rows.slice(0, 10);
    const ranks = competitionRanks(top.map((r) => r.xp));
    return { scope, weekStart: week, participants, entries: top.map((r, i) => this.entry(r, ranks[i], '')) };
  }

  /** Testlar uchun: keshni tozalash. */
  resetCache() {
    this.cache.clear();
  }

  private entry(r: Row, rank: number, me: string): LeaderboardEntry {
    const id = publicIdentity({ ...r, isPublic: !!r.isPublic, showFullName: !!r.showFullName });
    return { rank, ...id, xp: r.xp, isMe: r.userId === me };
  }

  private async top(scope: LeaderboardScope, week: string | null, nowMs: number) {
    const key = `${scope}:${week ?? ''}`;
    const hit = this.cache.get(key);
    if (hit && nowMs - hit.at < TTL_MS) return hit;
    const rows =
      scope === 'week'
        ? await this.prisma.$queryRaw<Row[]>(Prisma.sql`
            SELECT l."userId", SUM(l."grantedXp")::int AS xp, u."firstName", u."lastName", u."username",
                   p."isPublic", p."showFullName"
            FROM "XpLedger" l
            JOIN "User" u ON u."id" = l."userId"
            LEFT JOIN "Profile" p ON p."userId" = u."id"
            WHERE l."kind" = 'EARN' AND l."dayKey" >= ${week} AND u."role" = 'STUDENT'
            GROUP BY l."userId", u."firstName", u."lastName", u."username", p."isPublic", p."showFullName"
            HAVING SUM(l."grantedXp") > 0
            ORDER BY xp DESC, MAX(l."createdAt") ASC, l."userId" ASC
            LIMIT ${TOP}`)
        : await this.prisma.$queryRaw<Row[]>(Prisma.sql`
            SELECT w."userId", w."totalXpEarned" AS xp, u."firstName", u."lastName", u."username",
                   p."isPublic", p."showFullName"
            FROM "Wallet" w
            JOIN "User" u ON u."id" = w."userId"
            LEFT JOIN "Profile" p ON p."userId" = u."id"
            WHERE w."totalXpEarned" > 0 AND u."role" = 'STUDENT'
            ORDER BY w."totalXpEarned" DESC, w."updatedAt" ASC, w."userId" ASC
            LIMIT ${TOP}`);
    const participants = await this.countAbove(0, week);
    const val = { at: nowMs, rows, participants };
    this.cache.set(key, val);
    return val;
  }

  private async xpOf(userId: string, week: string | null): Promise<number> {
    if (week === null) {
      const w = await this.prisma.wallet.findUnique({ where: { userId }, select: { totalXpEarned: true } });
      return w?.totalXpEarned ?? 0;
    }
    const agg = await this.prisma.xpLedger.aggregate({ where: { userId, kind: 'EARN', dayKey: { gte: week } }, _sum: { grantedXp: true } });
    return agg._sum.grantedXp ?? 0;
  }

  /** XP'si `xp` dan katta bo'lgan o'quvchilar soni (xp=0 — barcha ishtirokchilar). */
  private async countAbove(xp: number, week: string | null): Promise<number> {
    const [r] =
      week === null
        ? await this.prisma.$queryRaw<[{ n: number }]>(Prisma.sql`
            SELECT COUNT(*)::int AS n FROM "Wallet" w JOIN "User" u ON u."id" = w."userId"
            WHERE u."role" = 'STUDENT' AND w."totalXpEarned" > ${xp}`)
        : await this.prisma.$queryRaw<[{ n: number }]>(Prisma.sql`
            SELECT COUNT(*)::int AS n FROM (
              SELECT l."userId" FROM "XpLedger" l JOIN "User" u ON u."id" = l."userId"
              WHERE l."kind" = 'EARN' AND l."dayKey" >= ${week} AND u."role" = 'STUDENT'
              GROUP BY l."userId" HAVING SUM(l."grantedXp") > ${xp}) t`);
    return r.n;
  }
}
