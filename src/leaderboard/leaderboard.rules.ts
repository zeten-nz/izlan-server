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

/**
 * Ommaviy ism. Maxfiylik: familiya faqat foydalanuvchi o'zi "to'liq ismni ko'rsatish"ni yoqqan bo'lsa to'liq,
 * aks holda bosh harf bilan ("Aziz K."). Ism bo'sh bo'lsa — "Izlanuvchi".
 */
export function displayName(firstName: string, lastName: string, showFullName: boolean): string {
  const f = firstName.trim();
  const l = lastName.trim();
  if (!f) return 'Izlanuvchi';
  if (!l) return f;
  return showFullName ? `${f} ${l}` : `${f} ${l[0].toUpperCase()}.`;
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
