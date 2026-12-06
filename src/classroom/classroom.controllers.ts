import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { PublicUser } from '../auth/auth.service';
import { Roles, RolesGuard } from '../auth/roles';
import { CurrentUser, SessionGuard } from '../auth/session.guard';
import { AskQuestionDto, ClassLessonDto, CreateClassDto, JoinClassDto, ReplyDto, UpdateClassDto } from './dto';
import { QuestionsService } from './questions.service';
import { StudentClassesService } from './student-classes.service';
import { TeacherClassesService } from './teacher-classes.service';

/** Ustoz: sinflar va o'quvchilar savollari. */
@Controller('staff')
@UseGuards(SessionGuard, RolesGuard)
@Roles('TEACHER', 'ADMIN')
@Throttle({ default: { limit: 240, ttl: 60_000 } })
export class TeacherClassesController {
  constructor(
    private readonly classes: TeacherClassesService,
    private readonly questions: QuestionsService,
  ) {}

  @Get('classes')
  list(@CurrentUser() user: PublicUser) {
    return this.classes.list(user);
  }

  @Post('classes')
  @HttpCode(200)
  create(@CurrentUser() user: PublicUser, @Body() dto: CreateClassDto) {
    return this.classes.create(user, dto);
  }

  @Get('classes/:id')
  get(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.classes.get(user, id);
  }

  @Put('classes/:id')
  update(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateClassDto) {
    return this.classes.update(user, id, dto);
  }

  @Post('classes/:id/archive')
  @HttpCode(200)
  archive(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.classes.setArchived(user, id, true);
  }

  @Post('classes/:id/unarchive')
  @HttpCode(200)
  unarchive(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.classes.setArchived(user, id, false);
  }

  @Post('classes/:id/code')
  @HttpCode(200)
  regenerate(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.classes.regenerateCode(user, id);
  }

  @Delete('classes/:id/members/:userId')
  removeMember(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string) {
    return this.classes.removeMember(user, id, userId);
  }

  @Post('classes/:id/lessons')
  @HttpCode(200)
  addLesson(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ClassLessonDto) {
    return this.classes.addLesson(user, id, dto.lessonId);
  }

  @Delete('classes/:id/lessons/:lessonId')
  removeLesson(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string, @Param('lessonId', ParseUUIDPipe) lessonId: string) {
    return this.classes.removeLesson(user, id, lessonId);
  }

  @Post('classes/:id/lessons/:lessonId/move/:dir')
  @HttpCode(200)
  moveLesson(
    @CurrentUser() user: PublicUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lessonId', ParseUUIDPipe) lessonId: string,
    @Param('dir') dir: string,
  ) {
    if (dir !== 'up' && dir !== 'down') throw new BadRequestException("Yo'nalish noto'g'ri");
    return this.classes.moveLesson(user, id, lessonId, dir);
  }

  @Get('questions')
  inbox(@CurrentUser() user: PublicUser, @Query('classId') classId?: string, @Query('status') status?: string) {
    const cid = classId && /^[0-9a-f-]{36}$/i.test(classId) ? classId : undefined;
    return this.questions.inbox(user, { classId: cid, status });
  }

  @Get('questions/count')
  openCount(@CurrentUser() user: PublicUser) {
    return this.questions.openCount(user);
  }

  @Post('questions/:id/reply')
  @HttpCode(200)
  reply(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReplyDto) {
    return this.questions.reply(user, id, dto.text);
  }

  @Post('questions/:id/resolve')
  @HttpCode(200)
  resolve(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.questions.resolveByTeacher(user, id);
  }

  /** Bir sahifadagi barcha ochiq savollarga bitta javob. */
  @Post('questions/group/:lessonId/:pageId/reply')
  @HttpCode(200)
  replyGroup(
    @CurrentUser() user: PublicUser,
    @Param('lessonId', ParseUUIDPipe) lessonId: string,
    @Param('pageId') pageId: string,
    @Body() dto: ReplyDto,
    @Query('classId') classId?: string,
  ) {
    const cid = classId && /^[0-9a-f-]{36}$/i.test(classId) ? classId : undefined;
    return this.questions.replyGroup(user, lessonId, pageId.slice(0, 64), dto.text, cid);
  }
}

/** O'quvchi: sinfga qo'shilish va savollar. */
@Controller('learning')
@UseGuards(SessionGuard, RolesGuard)
@Roles('STUDENT')
@Throttle({ default: { limit: 120, ttl: 60_000 } })
export class StudentClassesController {
  constructor(
    private readonly classes: StudentClassesService,
    private readonly questions: QuestionsService,
  ) {}

  @Get('classes')
  list(@CurrentUser() user: PublicUser) {
    return this.classes.list(user.id);
  }

  /** Kodni taxmin qilishga qarshi: daqiqasiga 10 ta urinish. */
  @Post('classes/join')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  join(@CurrentUser() user: PublicUser, @Body() dto: JoinClassDto) {
    return this.classes.join(user.id, dto.code);
  }

  @Get('classes/:id')
  get(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.classes.get(user.id, id);
  }

  @Delete('classes/:id')
  leave(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.classes.leave(user.id, id);
  }

  @Post('lessons/:id/questions')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  ask(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AskQuestionDto) {
    return this.questions.ask(user.id, id, dto);
  }

  @Get('lessons/:id/questions')
  forLesson(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.questions.mine(user.id, id);
  }

  @Get('questions')
  mine(@CurrentUser() user: PublicUser) {
    return this.questions.mine(user.id);
  }

  @Get('questions/unread')
  unread(@CurrentUser() user: PublicUser) {
    return this.questions.unreadCount(user.id);
  }

  @Post('questions/seen')
  @HttpCode(200)
  seen(@CurrentUser() user: PublicUser) {
    return this.questions.markSeen(user.id);
  }

  @Post('questions/:id/resolve')
  @HttpCode(200)
  resolve(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.questions.resolveByStudent(user.id, id);
  }
}
