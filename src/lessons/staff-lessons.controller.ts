import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { BoardDto } from '../classroom/dto';
import { Throttle } from '@nestjs/throttler';
import type { PublicUser } from '../auth/auth.service';
import { Roles, RolesGuard } from '../auth/roles';
import { CurrentUser, SessionGuard } from '../auth/session.guard';
import { CopyLessonDto, CreateLessonDto, DuplicateLessonDto, PreviewAnswerDto, SaveDraftDto, SetScopeDto } from './dto';
import { StaffLessonsService } from './staff-lessons.service';

/** Ustoz muhiti (Studio): darslarni yaratish, tahrirlash, nashr qilish. */
@Controller('staff')
@UseGuards(SessionGuard, RolesGuard)
@Roles('TEACHER', 'ADMIN')
@Throttle({ default: { limit: 240, ttl: 60_000 } })
export class StaffLessonsController {
  constructor(private readonly lessons: StaffLessonsService) {}

  @Get('catalog')
  catalog() {
    return this.lessons.catalog();
  }

  @Get('lessons')
  list(@CurrentUser() user: PublicUser) {
    return this.lessons.list(user);
  }

  @Post('lessons')
  @HttpCode(200)
  create(@CurrentUser() user: PublicUser, @Body() dto: CreateLessonDto) {
    return this.lessons.create(user, dto.topicId, dto.title, { doc: dto.doc, scope: dto.scope });
  }

  @Get('lessons/:id')
  get(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.lessons.get(user, id);
  }

  @Put('lessons/:id/draft')
  saveDraft(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveDraftDto) {
    return this.lessons.saveDraft(user, id, dto.rev, dto.title, dto.doc);
  }

  @Post('lessons/:id/publish')
  @HttpCode(200)
  publish(
    @CurrentUser() user: PublicUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('x-grammar-registry') grammarRegistryVersion?: string,
  ) {
    return this.lessons.publish(user, id, grammarRegistryVersion);
  }

  @Post('lessons/:id/unpublish')
  @HttpCode(200)
  unpublish(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.lessons.unpublish(user, id);
  }

  @Post('lessons/:id/duplicate')
  @HttpCode(200)
  duplicate(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DuplicateLessonDto) {
    return this.lessons.duplicate(user, id, dto.title, dto.topicId);
  }

  @Delete('lessons/:id')
  remove(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.lessons.remove(user, id);
  }

  @Get('lessons/:id/preview')
  preview(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.lessons.preview(user, id);
  }

  @Post('lessons/:id/preview/answer')
  @HttpCode(200)
  previewAnswer(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PreviewAnswerDto) {
    return this.lessons.previewAnswer(user, id, dto.blockId, dto.payload, dto.source);
  }

  @Put('lessons/:id/scope')
  setScope(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetScopeDto) {
    return this.lessons.setScope(user, id, dto.scope);
  }

  /** Sinfda dars o'tish (taqdimot): hamma sahifa ochiq + ustoz eslatmalari + doska yozuvlari. */
  @Get('lessons/:id/present')
  present(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string, @Query('source') source?: string) {
    return this.lessons.present(user, id, source === 'draft' ? 'draft' : source === 'published' ? 'published' : undefined);
  }

  @Get('lessons/:id/board')
  board(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.lessons.board(user, id);
  }

  @Put('lessons/:id/board/:pageId')
  saveBoard(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string, @Param('pageId') pageId: string, @Body() dto: BoardDto) {
    return this.lessons.saveBoard(user, id, pageId, dto.strokes);
  }

  /** Izlan kutubxonasi: nashr qilingan katalog darslari (nusxa olish uchun). */
  @Get('library')
  library() {
    return this.lessons.library();
  }

  @Post('library/:id/copy')
  @HttpCode(200)
  copy(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CopyLessonDto) {
    return this.lessons.copyFromLibrary(user, id, dto.topicId);
  }
}
