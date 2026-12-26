import {
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateConversationDto {
  @IsNotEmpty()
  @IsInt()
  // Ids the column can hold: past its range Postgres raises, which was a 500.
  @Min(1)
  @Max(2 ** 31 - 1)
  mentorId!: number;

  @IsOptional()
  @IsString()
  @MaxLength(180)
  title?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, any>;
}
