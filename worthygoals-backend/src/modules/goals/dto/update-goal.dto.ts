import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  Min,
  ValidateIf,
} from 'class-validator';
import { GoalStatus } from 'src/common/constants';
import { CreateGoalDto } from './create-goal.dto';

export class UpdateGoalDto extends PartialType(
  OmitType(CreateGoalDto, ['deadline'] as const),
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
    example: 0,
    description:
      'How hard the mentor pushes on this goal. Can only be lowered here; "Push harder" (POST /tasks/:id/explain) is what raises it',
  })
  // Not IsOptional: that lets null through to a NOT NULL column.
  @ValidateIf((_, v) => v !== undefined)
  @IsInt()
  @Min(0)
  pushLevel?: number;
}
