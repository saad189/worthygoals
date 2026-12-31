import { PartialType, OmitType } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { TaskStatus } from 'src/common/constants';
import { CreateTaskDto } from './create-task.dto';

export class UpdateTaskDto extends PartialType(
  // How often it repeats changes the habit from here on, not only this day: see
  // changeRhythm. What is left out of the two stays as it is.
  OmitType(CreateTaskDto, ['goalId'] as const),
) {
  @IsOptional()
  @IsEnum(TaskStatus)
  status?: TaskStatus;
}
