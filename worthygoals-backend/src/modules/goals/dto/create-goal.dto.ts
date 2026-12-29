import {
  IsString,
  IsOptional,
  IsEnum,
  IsInt,
  IsDateString,
  IsNumber,
  IsObject,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { GoalCategory } from 'src/common/constants';

// The most numeric(10,2) holds: past it Postgres raises, which was a 500.
export const STAKE_MAX = 99_999_999.99;

// Every free-text field is spliced into the mentor's system prompt. The quota
// counts calls, not tokens, so unbounded text let 20 free calls each burn a
// full context window.
export class CreateGoalDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Made by the app, one for each goal being set up. Sent again with the same id, the goal is not created twice: what is sent now replaces what was signed before',
  })
  // Not IsOptional: that lets null through to the primary key.
  @ValidateIf((_, v) => v !== undefined)
  @IsUUID()
  id?: string;

  @ApiProperty({ example: '20-minute morning run' })
  @IsString()
  @MaxLength(255)
  title: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ enum: GoalCategory, default: GoalCategory.POWER })
  @IsOptional()
  @IsEnum(GoalCategory)
  category?: GoalCategory;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsInt()
  // Ids the column can hold: past its range Postgres raises, which was a 500.
  @Min(1)
  @Max(2 ** 31 - 1)
  mentorId?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  costText?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  benefitText?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  failureText?: string;

  @ApiPropertyOptional({ example: '2026-12-31T00:00:00.000Z' })
  @IsOptional()
  @IsDateString()
  deadline?: string;

  // type/additionalProperties: without them the spec emitted `{}` and the
  // generated client typed this Record<string, never>, which no honest caller
  // could satisfy (ECC-2).
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: { frequency: 'weekly', days: [2, 4] },
    description:
      'frequency: daily, weekly or monthly. With weekly, days: the weekdays it falls on, 1 = Monday to 7 = Sunday',
  })
  @IsOptional()
  @IsObject()
  repeatRule?: Record<string, unknown>;

  @ApiPropertyOptional({ example: 50 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(STAKE_MAX)
  stakeAmount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(512)
  imageUri?: string;
}
