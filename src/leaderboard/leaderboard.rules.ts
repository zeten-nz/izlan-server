/**
 * Reyting qoidalari (sof funksiyalar — DB'siz test qilinadi). docs/izlan-2.0/06-QISM-5-MUSOBAQA.md
 */

/** Haftaning birinchi kuni (dushanba) kaliti — `dayKey` (Asia/Tashkent, YYYY-MM-DD) dan. */
export function weekStartKey(dayKey: string): string {
  const [y, m, d] = dayKey.split('-').map(Number);
  const at = new Date(Date.UTC(y, m - 1, d));
  const back = (at.getUTCDay() + 6) % 7; // dushanba=0 … yakshanba=6
  at.setUTCDate(at.getUTCDate() - back);
  return at.toISOString().slice(0, 10);
}

import { createHash } from 'node:crypto';

/** Barqaror taxallus: userId'dan (qaytarib bo'lmaydigan) 4 xonali raqam — "Izlanuvchi #0421". */
export function pseudonym(userId: string): string {
  const n = parseInt(createHash('sha256').update(`izlan-lb:${userId}`).digest('hex').slice(0, 8), 16) % 10_000;
  return `Izlanuvchi #${String(n).padStart(4, '0')}`;
}

export type PublicIdentity = { name: string; initials: string; username: string | null };

/**
 * Reytingdagi ko'rinish — profil sahifasi qoidasi bilan bir xil (profile.rules publicProfileView):
 *  - profil yopiq (yoki yo'q) → taxallus, username ham, ism ham yo'q;
 *  - ochiq, "to'liq ism" o'chiq → faqat @username;
 *  - ochiq + "to'liq ism" → ism familiya + username.
 */
export function publicIdentity(u: { userId: string; username: string; firstName: string; lastName: string; isPublic: boolean; showFullName: boolean }): PublicIdentity {
  if (!u.isPublic) return { name: pseudonym(u.userId), initials: 'I', username: null };
  const full = `${u.firstName.trim()} ${u.lastName.trim()}`.trim();
  if (u.showFullName && full) return { name: full, initials: initialsOf(u.firstName, u.lastName), username: u.username };
  return { name: `@${u.username}`, initials: u.username.slice(0, 2).toUpperCase(), username: u.username };
}

export function initialsOf(firstName: string, lastName: string): string {
  return `${firstName.trim()[0] ?? ''}${lastName.trim()[0] ?? ''}`.toUpperCase() || 'I';
}

/** Raqobat tartibi (1,2,2,4): teng XP — teng o'rin. Kiruvchi ro'yxat XP bo'yicha kamayish tartibida. */
export function competitionRanks(xps: number[]): number[] {
  const out: number[] = [];
  xps.forEach((xp, i) => out.push(i > 0 && xp === xps[i - 1] ? out[i - 1] : i + 1));
  return out;
}
