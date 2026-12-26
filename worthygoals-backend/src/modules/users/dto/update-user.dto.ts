import { PartialType } from '@nestjs/mapped-types';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, Max, Min, ValidateIf } from 'class-validator';
import { CHECK_IN_HOURS } from 'src/modules/notifications/types/notification-job.types';
import { CreateUserDto } from './create-user.dto';

export class UpdateUserDto extends PartialType(CreateUserDto) {
  @ApiPropertyOptional({
    type: 'integer',
    minimum: CHECK_IN_HOURS.min,
    maximum: CHECK_IN_HOURS.max,
    example: 20,
    description:
      'The hour of the evening push, in the user’s own zone. Evenings only.',
  })
  // Not IsOptional: that lets null through, and the column is NOT NULL.
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(CHECK_IN_HOURS.min)
  @Max(CHECK_IN_HOURS.max)
  readonly checkInHour?: number;
}
