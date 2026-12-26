import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsString,
  IsInt,
  IsOptional,
  IsEnum,
  IsDateString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TaskRepeatFrequency } from 'src/common/constants';

export class CreateTaskDto {
  @ApiProperty({ example: 'Morning 5km run' })
  @IsString()
  @MaxLength(255)
  title: string;

  @ApiProperty({ example: 'goal-uuid-here' })
  @IsUUID()
  goalId: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ example: '2026-06-01T07:00:00.000Z' })
  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @ApiPropertyOptional({
    enum: TaskRepeatFrequency,
    default: TaskRepeatFrequency.NONE,
  })
  @IsOptional()
  @IsEnum(TaskRepeatFrequency)
  repeatFrequency?: TaskRepeatFrequency;

  @ApiPropertyOptional({
    type: [Number],
    example: [2, 4],
    description:
      'Weekly only: the weekdays it falls on, 1 = Monday to 7 = Sunday. Without them it is every seven days',
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  repeatDays?: number[];
}
