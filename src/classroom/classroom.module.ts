import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RolesGuard } from '../auth/roles';
import { LessonsModule } from '../lessons/lessons.module';
import { StudentClassesController, TeacherClassesController } from './classroom.controllers';
import { QuestionsService } from './questions.service';
import { StudentClassesService } from './student-classes.service';
import { TeacherClassesService } from './teacher-classes.service';

/** Ustoz sinflari va "Tushunmadim" savollari. Doska yozuvlari va taqdimot — lessons modulida (dars egasi qoidasi bilan). */
@Module({
  imports: [AuthModule, LessonsModule],
  controllers: [TeacherClassesController, StudentClassesController],
  providers: [TeacherClassesService, StudentClassesService, QuestionsService, RolesGuard],
})
export class ClassroomModule {}
