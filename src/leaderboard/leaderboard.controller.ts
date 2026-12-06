import { Controller, Get, Module, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsOptional } from 'class-validator';
import { AuthModule } from '../auth/auth.module';
import type { PublicUser } from '../auth/auth.service';
import { Roles, RolesGuard } from '../auth/roles';
import { CurrentUser, SessionGuard } from '../auth/session.guard';
import { LeaderboardService, type LeaderboardScope } from './leaderboard.service';

class LeaderboardQueryDto {
  @IsOptional() @IsIn(['week', 'all']) scope?: LeaderboardScope;
}

/** GET /leaderboard?scope=week|all — top-50 + o'z o'rni. Sinf/viloyat kesimi keyingi bosqichda. */
@Controller('leaderboard')
@UseGuards(SessionGuard, RolesGuard)
@Roles('STUDENT')
@Throttle({ default: { limit: 60, ttl: 60_000 } })
export class LeaderboardController {
  constructor(private readonly board: LeaderboardService) {}

  @Get()
  view(@CurrentUser() user: PublicUser, @Query() q: LeaderboardQueryDto) {
    return this.board.view(user.id, q.scope ?? 'week');
  }
}

@Module({ imports: [AuthModule], controllers: [LeaderboardController], providers: [LeaderboardService], exports: [LeaderboardService] })
export class LeaderboardModule {}
