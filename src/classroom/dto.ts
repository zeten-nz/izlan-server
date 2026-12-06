import { IsArray, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export const QUESTION_TEXT_MAX = 500;
export const REPLY_TEXT_MAX = 1000;

export class CreateClassDto {
  @IsString()
  @IsNotEmpty({ message: 'Sinf nomini yozing' })
  @MaxLength(80, { message: 'Nom 80 belgidan oshmasin' })
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(60, { message: '60 belgidan oshmasin' })
  room?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300, { message: 'Havola juda uzun' })
  helpLink?: string;
}

export class UpdateClassDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'Sinf nomini yozing' })
  @MaxLength(80, { message: 'Nom 80 belgidan oshmasin' })
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60, { message: '60 belgidan oshmasin' })
  room?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300, { message: 'Havola juda uzun' })
  helpLink?: string;
}

export class ClassLessonDto {
  @IsUUID('all', { message: 'Dars tanlanmagan' })
  lessonId!: string;
}

export class JoinClassDto {
  @IsString()
  @IsNotEmpty({ message: 'Kodni yozing' })
  @MaxLength(20)
  code!: string;
}

export class AskQuestionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  pageId!: string;

  @IsIn(['NOT_UNDERSTOOD', 'WHY', 'MISTAKE'], { message: 'Savol turini tanlang' })
  kind!: 'NOT_UNDERSTOOD' | 'WHY' | 'MISTAKE';

  @IsOptional()
  @IsString()
  @MaxLength(QUESTION_TEXT_MAX, { message: `Savol ${QUESTION_TEXT_MAX} belgidan oshmasin` })
  text?: string;
}

export class ReplyDto {
  @IsString()
  @IsNotEmpty({ message: 'Javob yozing' })
  @MaxLength(REPLY_TEXT_MAX, { message: `Javob ${REPLY_TEXT_MAX} belgidan oshmasin` })
  text!: string;
}

export class BoardDto {
  /** Chiziqlar (tuzilishi zod bilan board.ts da tekshiriladi) */
  @IsArray({ message: "Doska yozuvi noto'g'ri" })
  strokes!: unknown[];
}
