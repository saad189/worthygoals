import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ExplanationReason } from 'src/common/constants';

export type WeekTrend = 'up' | 'flat' | 'down';

/** How often each reason was given for a skip. */
export class SkipReasonsDto implements Record<ExplanationReason, number> {
  @ApiProperty()
  couldnt!: number;

  @ApiProperty()
  forgot!: number;

  @ApiProperty()
  chose_not_to!: number;
}

/** One goal's week, with its mentor's in-voice commentary (Hi-Fi flow ⑥, screen 15). */
export class GoalWeekRowDto {
  @ApiProperty()
  goalId!: string;

  @ApiProperty()
  title!: string;

  /** personalityId slug — marcus / lyra / goggs. Drives the avatar + voice styling. */
  @ApiProperty()
  mentorPersonalityId!: string;

  @ApiProperty()
  mentorName!: string;

  @ApiProperty({ description: 'Completions logged this week (Mon–Sun).' })
  thisWeekCount!: number;

  @ApiProperty({ description: 'Completions logged the prior week.' })
  lastWeekCount!: number;

  @ApiProperty({
    description:
      'This week so far against last week up to the same day, in completions. A task still open today is not held against it.',
  })
  delta!: number;

  @ApiPropertyOptional({
    description:
      "This week's skips by the reason given. Counts only: never what the user wrote.",
  })
  skipReasons?: SkipReasonsDto;

  @ApiProperty({ enum: ['up', 'flat', 'down'] })
  trend!: WeekTrend;

  @ApiProperty({
    description: 'No completions this week — the row to talk about.',
  })
  danger!: boolean;

  @ApiProperty({
    description: "The goal's mentor reacting to the week, in voice.",
  })
  commentary!: string;

  @ApiPropertyOptional({
    description:
      'Set when the title reads as a crisis. commentary is then the help lines, from no mentor.',
  })
  safetyFlag?: boolean;
}

export class WeeklyReviewDto {
  @ApiProperty({ description: 'Monday 00:00 of the week under review (ISO).' })
  weekStart!: string;

  @ApiProperty({
    description: 'Sunday 23:59:59 of the week under review (ISO).',
  })
  weekEnd!: string;

  @ApiProperty({ description: 'ISO week number.' })
  weekNumber!: number;

  @ApiProperty({ description: 'Goals with at least one completion this week.' })
  onTrackCount!: number;

  @ApiProperty()
  totalGoals!: number;

  @ApiProperty({ type: [GoalWeekRowDto] })
  goals!: GoalWeekRowDto[];
}
