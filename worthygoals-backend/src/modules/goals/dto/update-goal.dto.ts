import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { GoalStatus } from 'src/common/constants';
import { MAX_PUSH_LEVEL } from '../../tasks/tasks.service';
import { CreateGoalDto, STAKE_MAX } from './create-goal.dto';

export class UpdateGoalDto extends PartialType(
  // Not id: a goal keeps the one it was created with.
  OmitType(CreateGoalDto, ['id', 'deadline', 'stakeAmount'] as const),
) {
  @IsOptional()
  @IsEnum(GoalStatus)
  status?: GoalStatus;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '2026-12-31',
    description: 'null removes the deadline',
  })
  @IsOptional()
  @IsDateString()
  deadline?: string | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 50,
    description: 'null removes the stake',
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(STAKE_MAX)
  stakeAmount?: number | null;

  @ApiPropertyOptional({
    example: 0,
    description:
      'How hard the mentor pushes on this goal. "Push harder" raises it one step at a time; it can be lowered to any level',
  })
  // Not IsOptional: that lets null through to a NOT NULL column.
  @ValidateIf((_, v) => v !== undefined)
  @IsInt()
  @Min(0)
  @Max(MAX_PUSH_LEVEL)
  pushLevel?: number;
}
