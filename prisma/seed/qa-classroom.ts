/**
 * FAQAT DEV: sinf/savol/doska oqimini va ustoz/admin sahifalarini (docs/ustoz-admin) qo'lda va brauzerda sinash uchun
 * hisoblar — qa_ustoz (TEACHER), qa_oquvchi (STUDENT), qa_admin (ADMIN). Parol kodda yo'q: QA_PASSWORD muhit o'zgaruvchisidan (server/.env). Takroriy ishga tushirish
 * xavfsiz: mavjud hisobning paroli yangilanadi, boshqa ma'lumotga tegilmaydi. Productionda ishlamaydi.
 *
 *   npx tsx prisma/seed/qa-classroom.ts           # yaratish / parolni yangilash
 *   npx tsx prisma/seed/qa-classroom.ts --remove  # hamma QA hisoblarini va ularning sinf/savol/darslarini o'chirish
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../../src/auth/crypto.util";

const USERS = [
  { username: "qa_ustoz", email: "qa_ustoz@example.test", firstName: "QA", lastName: "Ustoz", role: "TEACHER" as const },
  { username: "qa_oquvchi", email: "qa_oquvchi@example.test", firstName: "QA", lastName: "O'quvchi", role: "STUDENT" as const },
  { username: "qa_admin", email: "qa_admin@example.test", firstName: "QA", lastName: "Admin", role: "ADMIN" as const },
];

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("QA hisoblari productionda yaratilmaydi");
  const prisma = new PrismaClient();
  try {
    if (process.argv.includes("--remove")) {
      const users = await prisma.user.findMany({ where: { username: { in: USERS.map((u) => u.username) } }, select: { id: true } });
      const ids = users.map((u) => u.id);
      // Dars muallifi Restrict: avval QA ustozning darslari (versiyalar, progress — cascade)
      await prisma.lesson.deleteMany({ where: { authorId: { in: ids } } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
      console.log(`QA hisoblari o'chirildi: ${ids.length}`);
      return;
    }
    const password = process.env.QA_PASSWORD;
    if (!password || password.length < 10) throw new Error("server/.env ga QA_PASSWORD (kamida 10 belgi) yozing");
    const passwordHash = await hashPassword(password);
    for (const u of USERS) {
      await prisma.user.upsert({
        where: { username: u.username },
        create: { ...u, birthYear: 2000, passwordHash, emailVerifiedAt: new Date() },
        update: { passwordHash },
      });
      console.log(`✔ ${u.username} (${u.role})`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
