import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Answer } from '../learning/placement.engine';

/**
 * Mehmon daraja testi holati — bazada emas, imzolangan tokenda (HMAC-SHA256, AUTH_SECRET'dan alohida kalit).
 * Mijoz tokenni o'qiy oladi (o'z javoblari), lekin o'zgartira olmaydi. Javob to'g'riligi tokenda turadi, shuning uchun
 * imzo shart: aks holda mehmon natijani soxtalashtirib akkauntiga biriktirardi.
 *
 * Qayta yuborish (eski tokenni qayta ishlatish) mumkin — bu faqat mehmonning o'z-o'zini baholashi, boshqalarga ta'siri yo'q;
 * biriktirishda esa progressi bor yo'nalish darajasi o'zgartirilmaydi (guest.service claim).
 */
export type GuestState = {
  v: 1;
  /** directionId */
  d: string;
  /** berilgan savollar tartibi */
  q: string[];
  a: Answer[];
  /** boshlangan vaqt (ms) */
  t: number;
  /** tugagan bo'lsa: natija va vaqt */
  f?: { score: number; ord: number; at: number };
};

export const MAX_TOKEN_CHARS = 16_000;
/** Tugallanmagan test shuncha vaqt yashaydi */
export const IN_PROGRESS_TTL_MS = 24 * 3_600_000;
/** Natijani ro'yxatdan o'tgach biriktirish muddati */
export const CLAIM_TTL_MS = 7 * 86_400_000;

const b64 = (buf: Buffer) => buf.toString('base64url');

export function guestKey(authSecret: string): Buffer {
  return createHash('sha256').update(`izlan:guest-placement:v1:${authSecret}`).digest();
}

export function signState(state: GuestState, key: Buffer): string {
  const body = b64(Buffer.from(JSON.stringify(state)));
  const mac = b64(createHmac('sha256', key).update(body).digest());
  return `${body}.${mac}`;
}

/** Imzo, shakl va muddat tekshiriladi; yaroqsiz bo'lsa null. */
export function verifyState(token: unknown, key: Buffer, now = Date.now()): GuestState | null {
  if (typeof token !== 'string' || token.length > MAX_TOKEN_CHARS) return null;
  const [body, mac, extra] = token.split('.');
  if (!body || !mac || extra !== undefined) return null;
  const want = createHmac('sha256', key).update(body).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let s: GuestState;
  try {
    s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as GuestState;
  } catch {
    return null;
  }
  if (!s || s.v !== 1 || typeof s.d !== 'string' || !Array.isArray(s.q) || !Array.isArray(s.a) || typeof s.t !== 'number') return null;
  const age = now - (s.f ? s.f.at : s.t);
  if (age < 0 || age > (s.f ? CLAIM_TTL_MS : IN_PROGRESS_TTL_MS)) return null;
  return s;
}
