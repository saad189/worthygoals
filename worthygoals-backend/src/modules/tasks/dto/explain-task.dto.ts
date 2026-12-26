import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ExplanationReason } from 'src/common/constants';

export class ExplainTaskDto {
  @ApiProperty({ enum: ExplanationReason })
  @IsEnum(ExplanationReason)
  reason: ExplanationReason;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000) // sent to the model, stored and embedded
  freeText?: string;

  @ApiPropertyOptional({
    description: 'Personality ID for mentor reaction generation',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  personalityId?: string;

  @ApiPropertyOptional({
    description:
      'Seriousness check "Push harder": raise this goal\'s push level (capped) before the mentor reacts',
  })
  @IsOptional()
  @IsBoolean()
  pushHarder?: boolean;

  @ApiPropertyOptional({
    description:
      'When the user answered, for an answer sent late (offline). Ignored, in favour of now, if it is in the future, before the task existed, or over 7 days old',
    example: '2026-06-01T21:30:00.000Z',
  })
  @IsOptional()
  @IsDateString()
  answeredAt?: string;
}
