import type { Prisma, PrismaClient } from '@prisma/client';

type Db = Pick<PrismaClient, 'classroomLesson'> | Prisma.TransactionClient;

export interface ClassAccess {
  classroomId: string;
  classroomName: string;
  teacherName: string;
  room: string;
  helpLink: string;
  /** Arxivlangan sinf: dars ochiq qoladi (tarix), lekin savol yuborilmaydi */
  archived: boolean;
}

/**
 * O'quvchi qaysi darslarga SINF orqali kira oladi: dars a'zo bo'lgan sinfga biriktirilgan bo'lishi kerak.
 * Bir dars bir nechta sinfda bo'lsa — faol (arxivlanmagan) va eng avval qo'shilgan sinf tanlanadi.
 * Nashr holati bu yerda tekshirilmaydi (tugatilgan versiyani qayta ko'rish uchun); uni resolveVersion hal qiladi.
 */
export async function classLessonAccess(db: Db, userId: string, lessonIds: string[]): Promise<Map<string, ClassAccess>> {
  const out = new Map<string, ClassAccess>();
  if (lessonIds.length === 0) return out;
  const rows = await db.classroomLesson.findMany({
    where: { lessonId: { in: lessonIds }, classroom: { members: { some: { userId } } } },
    select: {
      lessonId: true,
      classroom: {
        select: {
          id: true,
          name: true,
          room: true,
          helpLink: true,
          archivedAt: true,
          createdAt: true,
          teacher: { select: { firstName: true, lastName: true } },
        },
      },
    },
  });
  rows.sort(
    (a, b) =>
      Number(!!a.classroom.archivedAt) - Number(!!b.classroom.archivedAt) ||
      a.classroom.createdAt.getTime() - b.classroom.createdAt.getTime() ||
      (a.classroom.id < b.classroom.id ? -1 : 1),
  );
  for (const r of rows) {
    if (out.has(r.lessonId)) continue;
    out.set(r.lessonId, {
      classroomId: r.classroom.id,
      classroomName: r.classroom.name,
      teacherName: `${r.classroom.teacher.firstName} ${r.classroom.teacher.lastName}`.trim(),
      room: r.classroom.room,
      helpLink: r.classroom.helpLink,
      archived: !!r.classroom.archivedAt,
    });
  }
  return out;
}

/** Qo'shilish kodi alifbosi: 0/O, 1/I/L kabi chalkash belgilarsiz (31 ta belgi → 31^6 ≈ 887 mln variant). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const JOIN_CODE_LEN = 6;

export function generateJoinCode(random: (n: number) => Buffer): string {
  const bytes = random(JOIN_CODE_LEN);
  let s = '';
  for (let i = 0; i < JOIN_CODE_LEN; i++) s += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return s;
}

/** Foydalanuvchi yozgan kodni normallashtiradi: bo'shliq/chiziqlarsiz, katta harf. */
export function normalizeJoinCode(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}

/**
 * Onlayn guruh havolasi: faqat https va hostli URL (javascript:, data:, http: rad etiladi). Bo'sh = yo'q.
 * Qaytaradi: normallashgan havola yoki null (yaroqsiz).
 */
export function normalizeHelpLink(input: string): string | null {
  const v = input.trim();
  if (!v) return '';
  if (v.length > 300) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}
