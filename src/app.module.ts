import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module';
import { BillingModule } from './billing/billing.module';
import { HealthModule } from './health/health.controller';
import { AchievementsModule } from './achievements/achievements.module';
import { AdminModule } from './admin/admin.module';
import { GuestModule } from './guest/guest.controller';
import { LeaderboardModule } from './leaderboard/leaderboard.controller';
import { LearningModule } from './learning/learning.module';
import { LessonsModule } from './lessons/lessons.module';
import { ClassroomModule } from './classroom/classroom.module';
import { NotebookModule } from './notebook/notebook.module';
import { ProfileModule } from './profile/profile.module';
import { QuizModule } from './quiz/quiz.module';
import { ShopModule } from './shop/shop.module';
import { XpModule } from './xp/xp.module';
import { AppConfigModule } from './config/config.module';
import { PrismaModule } from './prisma/prisma.service';

@Module({
  imports: [
    AppConfigModule,
    PrismaModule,
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
    AuthModule,
    LearningModule,
    AdminModule,
    LessonsModule,
    ClassroomModule,
    NotebookModule,
    ProfileModule,
    XpModule,
    LeaderboardModule,
    GuestModule,
    QuizModule,
    ShopModule,
    AchievementsModule,
    BillingModule,
    HealthModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
