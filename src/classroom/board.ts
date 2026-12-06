import { z } from 'zod';

/**
 * Doska chizig'i. Koordinatalar sahna birligida (1600x900 mantiqiy sahna); sahnadan tashqarida chizish ham mumkin
 * (doska butun ekranni qoplaydi), shuning uchun chegara kengroq. `points` — tekis ro'yxat: [x1, y1, x2, y2, ...].
 */
export const BOARD_LIMITS = { strokes: 600, points: 4000, totalPoints: 60_000 } as const;

// zod 4: z.number() Infinity/NaN'ni allaqachon rad etadi
const coord = z.number().min(-4000).max(6000);

export const strokeSchema = z.object({
  tool: z.enum(['pen', 'marker', 'highlighter', 'arrow']),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  width: z.number().min(1).max(80),
  points: z.array(coord).min(2).max(BOARD_LIMITS.points),
});

export const strokesSchema = z
  .array(strokeSchema)
  .max(BOARD_LIMITS.strokes)
  .refine((s) => s.every((x) => x.points.length % 2 === 0), { message: "Nuqtalar juft bo'lishi kerak" })
  .refine((s) => s.reduce((n, x) => n + x.points.length, 0) <= BOARD_LIMITS.totalPoints, { message: 'Doska yozuvi juda katta' });

export type Stroke = z.infer<typeof strokeSchema>;

export function parseStrokes(input: unknown): { ok: true; strokes: Stroke[] } | { ok: false; message: string } {
  const r = strokesSchema.safeParse(input);
  if (!r.success) return { ok: false, message: r.error.issues[0]?.message ?? "Doska yozuvi noto'g'ri" };
  // Koordinatalarni 1 kasr xonasigacha yaxlitlaymiz: hajm kichrayadi, ko'rinish o'zgarmaydi
  return { ok: true, strokes: r.data.map((s) => ({ ...s, points: s.points.map((n) => Math.round(n * 10) / 10) })) };
}
