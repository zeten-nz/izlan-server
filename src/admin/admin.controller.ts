import { Body, Controller, Get, Header, HttpCode, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AccountFieldsDto } from '../auth/dto';
import { Roles, RolesGuard } from '../auth/roles';
import { SessionGuard } from '../auth/session.guard';
import { AdminService } from './admin.service';

/** Admin: bosh sahifa statistikasi, ustozlar ro'yxati (faqat o'qish) va ustoz qo'shish. */
@Controller('admin')
@UseGuards(SessionGuard, RolesGuard)
@Roles('ADMIN')
@Throttle({ default: { limit: 30, ttl: 60_000 } })
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('stats')
  @Header('Cache-Control', 'no-store')
  stats() {
    return this.admin.stats();
  }

  @Get('teachers')
  @Header('Cache-Control', 'no-store')
  teachers() {
    return this.admin.teachers();
  }

  @Post('teachers')
  @HttpCode(200)
  createTeacher(@Body() dto: AccountFieldsDto) {
    return this.admin.createTeacher(dto);
  }
}
