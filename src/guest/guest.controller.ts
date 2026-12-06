import { Body, Controller, Get, HttpCode, Module, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { AuthModule } from '../auth/auth.module';
import type { PublicUser } from '../auth/auth.service';
import { Roles, RolesGuard } from '../auth/roles';
import { CurrentUser, SessionGuard } from '../auth/session.guard';
import { LeaderboardModule } from '../leaderboard/leaderboard.controller';
import { LeaderboardService, type LeaderboardScope } from '../leaderboard/leaderboard.service';
import { MAX_TOKEN_CHARS } from './guest-token';
import { GuestService } from './guest.service';

class StartDto {
  @IsUUID('all') directionId!: string;
}
class AnswerDto {
  @IsString() @MaxLength(MAX_TOKEN_CHARS) token!: string;
  @IsUUID('all') questionId!: string;
  @IsInt() @Min(0) @Max(3) choice!: number;
}
class ClaimDto {
  @IsString() @MaxLength(MAX_TOKEN_CHARS) token!: string;
}
class BoardQueryDto {
  @IsOptional() @IsIn(['week', 'all']) scope?: LeaderboardScope;
}

/**
 * Ochiq (sessiyasiz) mehmon endpointlari — /public/*. Shaxsiy ma'lumot qaytarmaydi:
 * katalog nomlari, reyting top-10 (maxfiylik qoidasi bilan), imzolangan test tokeni.
 */
@Controller('public')
@Throttle({ default: { limit: 60, ttl: 60_000 } })
export class PublicController {
  constructor(
    private readonly guest: GuestService,
    private readonly board: LeaderboardService,
  ) {}

  @Get('catalog')
  catalog() {
    return this.guest.catalog();
  }

  @Get('leaderboard')
  leaderboard(@Query() q: BoardQueryDto) {
    return this.board.publicTop(q.scope ?? 'week');
  }

  @Post('placement/start')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  start(@Body() dto: StartDto) {
    return this.guest.start(dto.directionId);
  }

  @Post('placement/answer')
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  answer(@Body() dto: AnswerDto) {
    return this.guest.answer(dto.token, dto.questionId, dto.choice);
  }
}

/** Ro'yxatdan o'tgan o'quvchi mehmon natijasini akkauntiga biriktiradi. */
@Controller('learning/guest-placement')
@UseGuards(SessionGuard, RolesGuard)
@Roles('STUDENT')
@Throttle({ default: { limit: 10, ttl: 60_000 } })
export class GuestClaimController {
  constructor(private readonly guest: GuestService) {}

  @Post('claim')
  @HttpCode(200)
  claim(@CurrentUser() user: PublicUser, @Body() dto: ClaimDto) {
    return this.guest.claim(user.id, dto.token);
  }
}

@Module({ imports: [AuthModule, LeaderboardModule], controllers: [PublicController, GuestClaimController], providers: [GuestService] })
export class GuestModule {}
