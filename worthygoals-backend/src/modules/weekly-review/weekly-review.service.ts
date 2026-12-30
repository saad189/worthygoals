import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Goal, Task } from 'src/database/models';
import {
  ExplanationReason,
  GoalStatus,
  TaskRepeatFrequency,
  TaskStatus,
} from 'src/common/constants';
import { AiGatewayService } from 'src/core/ai/gateway/ai-gateway.service';
import { SafetyService } from 'src/core/safety/safety.service';
import { nextDueOn, nothingLeft, NOTHING_LEFT_LINE } from '../tasks/task-chain';
import { UsersService } from '../users/users.service';
import {
  addDays,
  localDay,
  mondayOf,
  zonedMidnight,
} from 'src/common/timezone';
import {
  GoalWeekRowDto,
  SkipReasonsDto,
  WeeklyReviewDto,
  WeekTrend,
} from './dto/weekly-review.dto';

/**
 * Per-mentor fallback commentary, keyed by trend, used when the AI path is
 * unavailable so the weekly review always renders. `none` is a week with zero
 * completions: 0-vs-0 is trend `flat`, and Lyra's flat line ("A steady week")
 * was shown on a goal with nothing done and two skips (QA-34). `soFar` is a
 * running week that the whole of last week can't be held against yet.
 * `finished` is a goal with nothing left to do. These answer
 * someone who may be in a bad week without a model to notice it, so they talk
 * about the count, never about the person. `personalityId === slug` on
 * the WG roster, so the same id drives the YAML persona and the frontend avatar.
 */
const FALLBACK: Record<
  string,
  Record<WeekTrend | 'none' | 'soFar' | 'finished', string>
> = {
  marcus: {
    none: 'Nothing done this week. Begin small.',
    up: 'More than last week. Hold the line.',
    flat: 'Steady. Steadiness is its own discipline.',
    down: 'Fewer than last week. Begin with the next one.',
    soFar: 'Some of it is done, and the week is not over.',
    finished: 'What you set here is done. Let it rest.',
  },
  lyra: {
    none: "This one hasn't had a day this week. No verdict — just pick one small start.",
    up: 'You showed up more this week — feel that.',
    flat: 'A steady week. That counts too.',
    down: 'A quieter week. Be gentle, then begin again.',
    soFar: 'You showed up, and the week is still open.',
    finished: 'Everything you set for this one is done. Enjoy that.',
  },
  goggs: {
    none: 'ZERO THIS WEEK. ONE REP CHANGES THAT.',
    up: 'MORE REPS. KEEP STACKING.',
    flat: 'SAME AS LAST WEEK. BUILD ON IT.',
    down: 'FEWER THAN LAST WEEK. THE NEXT REP COUNTS.',
    soFar: "REPS ON THE BOARD. WEEK ISN'T OVER.",
    finished: 'ALL OF IT DONE. NOTHING LEFT ON THIS ONE.',
  },
};

const REASON_WORDS: Record<ExplanationReason, string> = {
  [ExplanationReason.COULDNT]: "couldn't",
  [ExplanationReason.FORGOT]: 'forgot',
  [ExplanationReason.CHOSE_NOT_TO]: 'chose not to',
};

/**
 * Caller system line: what the counts count. "Read Ten Pages of History Daily"
 * with 2 completions was told "Two pages read. Aim for ten next week."
 * "Read 12 books this year" with 3 was told "Three books this week".
 */
const COUNTS_LINE =
  'Each time counted is one day on which the user did the whole task the goal names. A number in the goal is the size of that task, not a count for the week. "Drink 8 glasses of water", done 3 times, is three days of eight glasses: never three glasses, and never short of eight. Speak of days or times, and never turn the goal\'s number into a target for next week. If the number is instead a total to reach over a longer time ("Read 12 books this year"), each time is only one day of working towards it, and you do not know how far along they are: 3 times is three days of reading, never three books. Never call them behind, ahead or on schedule.';

/** Caller system line for a task still open today: with nothing done, or on Sunday. */
const openLine = (done: boolean) =>
  `A task of this goal is still open today and can still be done. ${done ? 'Speak of the week "so far"' : 'Say that nothing got done so far'}, and point them to today, not to next week.`;

/**
 * Caller system lines before Sunday: the personas review "at week's end", and
 * told someone on a Tuesday to hit four days next week. A weekly goal done on
 * Monday has nothing more to give, though: "complete the task before the week
 * is done."
 */
const weekLine = (daysLeft: number) =>
  `This week is not over: ${daysLeft} day(s) of it are left after today. Speak of the week "so far", and point them to the rest of this week, not to next week.`;
const DONE_FOR_NOW_LINE =
  'This week is not over, but nothing more of this goal is due in it. Do not ask for more this week, and never say that it is still to be done or not enough. If it comes round again, look ahead only to that.';

/** Caller system line, sent only when there are reasons to answer. */
const REASONS_LINE =
  'The summary ends with the reasons the user gave for the skips. Let your reply answer that pattern, in plain words and without blame: "couldn\'t" means something got in their way, not a lack of will; "forgot" means it slipped their mind; "chose not to" means they decided it.';

const DEFAULT_PERSONALITY = 'marcus';
const DEFAULT_MENTOR_NAME = 'Marcus';

@Injectable()
export class WeeklyReviewService {
  private readonly logger = new Logger(WeeklyReviewService.name);

  constructor(
    @InjectRepository(Goal) private readonly goalRepo: Repository<Goal>,
    private readonly usersService: UsersService,
    private readonly gateway: AiGatewayService,
    private readonly safety: SafetyService,
  ) {}

  async getReview(sub: string): Promise<WeeklyReviewDto> {
    const user = await this.usersService.findByAccountSub(sub);
    if (!user) throw new NotFoundException('User not found');

    // The user's Monday–Sunday, bounded by their own local midnights.
    const today = localDay(user.timezone);
    const monday = mondayOf(today);
    const weekStart = zonedMidnight(monday, user.timezone);
    const weekEnd = zonedMidnight(addDays(monday, 7), user.timezone); // exclusive
    const lastWeekStart = zonedMidnight(addDays(monday, -7), user.timezone);

    const goals = await this.goalRepo.find({
      where: { userId: user.id, status: GoalStatus.ACTIVE },
      relations: ['tasks', 'tasks.completions', 'tasks.explanations', 'mentor'],
      order: { createdAt: 'DESC' },
    });

    const rows = await Promise.all(
      goals.map((goal) =>
        this.buildRow(
          user.id,
          goal,
          weekStart,
          weekEnd,
          lastWeekStart,
          monday,
          today,
          user.timezone,
        ),
      ),
    );

    const onTrackCount = rows.filter((r) => !r.danger).length;
    const weekEndInclusive = new Date(weekEnd.getTime() - 1);

    return {
      weekStart: weekStart.toISOString(),
      weekEnd: weekEndInclusive.toISOString(),
      // Local noon of the user's Monday: isoWeekNumber reads calendar fields.
      weekNumber: this.isoWeekNumber(new Date(`${monday}T12:00:00`)),
      onTrackCount,
      totalGoals: rows.length,
      goals: rows,
    };
  }

  private async buildRow(
    userId: number,
    goal: Goal,
    weekStart: Date,
    weekEnd: Date,
    lastWeekStart: Date,
    monday: string,
    today: string,
    timezone: string,
  ): Promise<GoalWeekRowDto> {
    const tasks = goal.tasks ?? [];
    const completionDates = tasks.flatMap((t) =>
      (t.completions ?? []).map((c) => new Date(c.createdAt)),
    );

    // By calendar day, not from midnight to midnight: where the clocks jump at
    // midnight a day has none, and the evening before it was counted as today.
    const sunday = addDays(monday, 6);
    const lastMonday = addDays(monday, -7);
    const doneOn = completionDates
      .filter((d) => d >= lastWeekStart)
      .map((d) => localDay(timezone, d));
    const within = (from: string, to: string) =>
      doneOn.filter((day) => day >= from && day <= to);
    const thisWeek = within(monday, sunday);
    const lastWeek = within(lastMonday, addDays(monday, -1));
    const thisWeekCount = thisWeek.length;
    const lastWeekCount = lastWeek.length;

    // Explanations are the "Not today" answers — the misses the user owned up to.
    // A task done after all keeps its explanation, but is no longer a miss.
    const skips = tasks
      .filter((t) => t.status === TaskStatus.SKIPPED)
      .flatMap((t) => t.explanations ?? [])
      .filter(({ createdAt }) => {
        const at = new Date(createdAt);
        return at >= weekStart && at < weekEnd;
      });
    const skipReasons: SkipReasonsDto = {
      couldnt: 0,
      forgot: 0,
      chose_not_to: 0,
    };
    for (const { reason } of skips) skipReasons[reason]++;

    // A goal whose days are still to come, or a monthly one: nothing was missed,
    // and the personas are told to say that nothing got done. An open task can
    // still be done until its day is over: a goal made at noon was red by one.
    // Not a one-off that a day of this week has already passed over:
    // carryOverOneOffs moves it to today every night.
    // ponytail: its first day isn't kept, so it is taken to be the day it was
    // made, or for a habit set to once the day after the one before it. One made
    // for a later day (API only) and one on a goal resumed today read as missed
    // a day early, and one moved up from a longer rhythm on the way to once is
    // not marked until that rhythm's day; a first-day column would tell.
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const firstDay = (t: Task): string => {
      const before = byId.get(t.parentTaskId ?? '');
      return before?.dueOn &&
        before.repeatFrequency !== TaskRepeatFrequency.NONE
        ? nextDueOn(before.dueOn, before, before.dueOn)
        : localDay(timezone, t.createdAt);
    };
    const openToday = tasks.filter(
      (t) => t.dueOn === today && t.status === TaskStatus.PENDING,
    );
    const notMissed = openToday.filter(
      (t) =>
        t.repeatFrequency !== TaskRepeatFrequency.NONE ||
        today === monday ||
        firstDay(t) >= today,
    );
    const noneDue = tasks.every(
      (t) =>
        notMissed.includes(t) ||
        (t.dueOn && (t.dueOn < monday || t.dueOn > today)),
    );
    const nothingDue = thisWeekCount === 0 && !skips.length && noneDue;
    const finished = nothingLeft(tasks, today);
    // Not a finished goal: one done on Sunday, with the answer sent on Monday,
    // is on this week's list by then.
    const danger = thisWeekCount === 0 && !nothingDue && !finished;

    // The week so far against last week up to the same day: two days by Tuesday
    // read "-1" against a whole week of three. Nor is it down for what can still
    // be done today, or every morning would start with a "-1".
    const lastToday = addDays(today, -7);
    const onToday =
      within(today, today).length - within(lastToday, lastToday).length;
    const untilToday =
      thisWeekCount - within(lastMonday, lastToday).length - onToday;
    const delta =
      untilToday + Math.max(onToday, Math.min(0, onToday + openToday.length));
    const trend: WeekTrend = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';

    // An overdue one-off counts: the hourly job moves it to today. That job also
    // adds the next row of a habit, so the newest one is asked when that will
    // be. Not an older one: a pause or a delete has moved the days since.
    const followed = new Set(tasks.map((t) => t.parentTaskId));
    const moreThisWeek = tasks.some((t) => {
      if (!t.dueOn) return false;
      const repeats = t.repeatFrequency !== TaskRepeatFrequency.NONE;
      return (
        (t.status === TaskStatus.PENDING &&
          (t.dueOn >= today || !repeats) &&
          t.dueOn <= sunday) ||
        (repeats &&
          !followed.has(t.id) &&
          nextDueOn(t.dueOn, t, addDays(today, 1)) <= sunday)
      );
    });

    const personalityId = goal.mentor?.personalityId ?? DEFAULT_PERSONALITY;
    const mentorName = goal.mentor?.name ?? DEFAULT_MENTOR_NAME;

    const nothingDueLine = openToday.length
      ? 'Nothing to count yet. Today is still open.'
      : finished
        ? 'Everything set for this goal is done.'
        : 'Nothing has been due so far this week.';
    // The help lines, as when a task under this title is answered: neither a
    // mentor nor a fallback line about reps should comment on it.
    const safetyFlag =
      (!nothingDue || finished) && this.safety.isCrisisSignal(goal.title);
    // Nor is a finished goal told that nothing got done.
    const commentary = safetyFlag
      ? this.safety.getCrisisResponse()
      : nothingDue || (finished && thisWeekCount === 0)
        ? nothingDueLine
        : await this.generateCommentary(
            userId,
            personalityId,
            goal.title,
            // The mentor is told days: "3 times" of "Write 10 songs" came back
            // as three songs, and two tasks done in one day as two days.
            new Set(thisWeek).size,
            new Set(lastWeek).size,
            skips.length,
            skipReasons,
            trend,
            delta,
            openToday.length > 0,
            moreThisWeek,
            finished,
            (Date.parse(sunday) - Date.parse(today)) / 86_400_000,
          );

    return {
      goalId: goal.id,
      title: goal.title,
      mentorPersonalityId: personalityId,
      mentorName,
      thisWeekCount,
      lastWeekCount,
      delta,
      skipReasons,
      trend,
      danger,
      commentary,
      safetyFlag,
    };
  }

  private async generateCommentary(
    userId: number,
    personalityId: string,
    goalTitle: string,
    daysThisWeek: number,
    daysLastWeek: number,
    skipsThisWeek: number,
    skipReasons: SkipReasonsDto,
    trend: WeekTrend,
    delta: number,
    openToday: boolean,
    moreThisWeek: boolean,
    finished: boolean,
    daysLeft: number,
  ): Promise<string> {
    // The whole of last week is told, so only where that is fair and says what
    // the card says. Two days by Tuesday are not one less than a whole week of
    // three, and the card counts tasks, against the same days of last week:
    // "same as last week" must not stand under its "+1".
    const by = daysThisWeek - daysLastWeek;
    const running = daysLeft > 0 || openToday;
    const comparable = by === delta && !(running && by < 0);
    const key = finished
      ? 'finished'
      : daysThisWeek === 0
        ? 'none'
        : !comparable && running
          ? 'soFar'
          : trend;
    const fallback =
      FALLBACK[personalityId]?.[key] ?? FALLBACK[DEFAULT_PERSONALITY][key];

    // Counts only. What the user wrote about a skip stays out of this prompt.
    const reasons = Object.values(ExplanationReason)
      .filter((r) => skipReasons[r] > 0)
      .map((r) => `${REASON_WORDS[r]}: ${skipReasons[r]}`)
      .join(', ');

    // With the difference: 3 against 1 was told "one more than last week".
    const lastWeek = comparable
      ? `; last week: done on ${daysLastWeek} day(s). Trend: ${trend}${by ? ` by ${Math.abs(by)}` : ''}.`
      : '.';
    // No counts for a finished goal: "One day. Not enough. Push harder."
    const summary = finished
      ? `Goal: ${goalTitle}. This week the user did the last of what they had set for it. Nothing of it is left to do.`
      : `Goal: ${goalTitle}. This week: whole task done on ${daysThisWeek} day(s), ` +
        `skipped ${skipsThisWeek} time(s)${lastWeek}` +
        (reasons ? ` Reasons given for the skips: ${reasons}.` : '');

    const dayLine =
      openToday && (daysThisWeek === 0 || daysLeft === 0)
        ? openLine(daysThisWeek > 0)
        : daysLeft > 0
          ? moreThisWeek
            ? weekLine(daysLeft)
            : DONE_FOR_NOW_LINE
          : null;
    const lines = finished
      ? [NOTHING_LEFT_LINE]
      : [COUNTS_LINE, reasons && REASONS_LINE, dayLine].filter(
          (line): line is string => !!line,
        );

    try {
      const result = await this.gateway.chat({
        userId,
        feature: 'weekly-review',
        personalityId,
        event: 'weekly.review',
        messages: [
          ...lines.map((content) => ({ role: 'system' as const, content })),
          { role: 'user', content: summary },
        ],
      });
      const text = result.text?.trim();
      return text && text.length > 0 ? text : fallback;
    } catch (err: any) {
      // A flaky model must not block the review — fall back to a template line.
      this.logger.warn(
        `Weekly-review commentary for "${personalityId}" failed (${err?.message}); using fallback`,
      );
      return fallback;
    }
  }

  /** ISO-8601 week number (weeks start Monday; week 1 holds the first Thursday). */
  private isoWeekNumber(d: Date): number {
    const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const dayNum = (date.getUTCDay() + 6) % 7; // Mon=0 … Sun=6
    date.setUTCDate(date.getUTCDate() - dayNum + 3); // nearest Thursday
    const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
    const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
    firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
    return (
      1 +
      Math.round((date.getTime() - firstThursday.getTime()) / (7 * 86_400_000))
    );
  }
}
