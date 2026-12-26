import { EntityManager } from 'typeorm';
import { Task } from 'src/database/models';
import { TaskRepeatFrequency } from 'src/common/constants';
import { CRON_LOCK } from 'src/common/cron/run-exclusive';
import {
  addDays,
  addMonthsClamped,
  dueOnDay,
  isoWeekday,
} from 'src/common/timezone';

/*
 * A repeating task is a chain of rows, one per occurrence, each pointing at
 * the one before it (parentTaskId). The newest is the only one nothing points
 * at, and the habit rolls forward from there. A goal can hold several chains
 * (POST /tasks), so the chain is the habit, not the goal.
 *
 * Deleting a row must therefore never leave the one before it looking like the
 * newest: that is what brought deleted days back and forked a habit in two.
 */

/**
 * Serialises everything that adds or removes occurrences, until the
 * transaction ends. Take it before reading the chain.
 *
 * The two-key form is a separate lock space from the hourly job's own
 * pg_try_advisory_lock, so holding this can't make the job skip its run.
 *
 * ponytail: one lock for every user, held for a page of the job or one
 * delete/resume/rename. Key it on the goal if those ever queue up.
 */
export async function lockChains(em: EntityManager): Promise<void> {
  await em.query('SELECT pg_advisory_xact_lock($1, 0)', [
    CRON_LOCK.recurringTasks,
  ]);
}

type Rhythm = Pick<Task, 'repeatFrequency' | 'repeatDays'>;

/**
 * How often a task comes back, from a request or the AI draft. Days that are
 * not all ISO weekdays are dropped, which leaves a plain weekly: a 0 means they
 * were counted some other way. All seven are a daily.
 */
export function rhythmOf(frequency: unknown, days?: unknown): Rhythm {
  const repeatFrequency =
    Object.values(TaskRepeatFrequency).find(
      (f) =>
        typeof frequency === 'string' && String(f) === frequency.toLowerCase(),
    ) ?? TaskRepeatFrequency.NONE;
  const chosen =
    repeatFrequency === TaskRepeatFrequency.WEEKLY && Array.isArray(days)
      ? [...new Set<number>(days)].sort()
      : [];
  if (
    !chosen.length ||
    !chosen.every((d) => Number.isInteger(d) && d >= 1 && d <= 7)
  )
    return { repeatFrequency, repeatDays: undefined };
  return chosen.length === 7
    ? { repeatFrequency: TaskRepeatFrequency.DAILY, repeatDays: undefined }
    : { repeatFrequency, repeatDays: chosen };
}

/** The row that follows `task` in its chain, due on `dueOn`. */
export function nextOccurrence(
  task: Pick<
    Task,
    | 'id'
    | 'goalId'
    | 'title'
    | 'repeatFrequency'
    | 'repeatDays'
    | 'occurrenceIndex'
  > & { description?: string | null },
  dueOn: string,
  timezone: string,
) {
  return {
    goalId: task.goalId,
    title: task.title,
    description: task.description ?? undefined,
    repeatFrequency: task.repeatFrequency,
    repeatDays: task.repeatDays,
    occurrenceIndex: task.occurrenceIndex + 1,
    parentTaskId: task.id,
    ...dueOnDay(dueOn, timezone),
  };
}

/**
 * Deletes occurrences and closes the gap each leaves, so the row after it
 * points at the row before it. Pass them newest first.
 *
 * ponytail: one UPDATE per row. A resume removes at most the days missed
 * since the last one; batch it if that ever reaches thousands.
 */
export async function removeOccurrences(
  em: EntityManager,
  tasks: Task[],
): Promise<void> {
  for (const task of tasks) {
    await em.update(
      Task,
      { parentTaskId: task.id },
      { parentTaskId: task.parentTaskId },
    );
  }
  await em.remove(tasks);
}

/** The first day the task falls on from `day` on, `day` included. */
export function firstDueOn(
  day: string,
  { repeatFrequency, repeatDays }: Rhythm,
): string {
  if (repeatFrequency !== TaskRepeatFrequency.WEEKLY || !repeatDays?.length)
    return day;
  let d = day;
  while (!repeatDays.includes(isoWeekday(d))) d = addDays(d, 1);
  return d;
}

// Steps from the parent's dueDate until the result is today or later, so a
// missed cron run catches up instead of leaving every later occurrence due
// in the past (and therefore never on the today screen).
// All in calendar days ("YYYY-MM-DD"), so DST and timezone changes can't
// drift it. `today` is the user's local day.
export function nextDueOn(from: string, rhythm: Rhythm, today: string): string {
  let d = from;
  let months = 0;
  do {
    switch (rhythm.repeatFrequency) {
      case TaskRepeatFrequency.DAILY:
        d = addDays(d, 1);
        break;
      case TaskRepeatFrequency.WEEKLY:
        d = rhythm.repeatDays?.length
          ? firstDueOn(addDays(d, 1), rhythm)
          : addDays(d, 7);
        break;
      case TaskRepeatFrequency.MONTHLY:
        // From the original day each time: Jan 31 → Feb 28 → Mar 31.
        d = addMonthsClamped(from, ++months);
        break;
      default:
        return d;
    }
  } while (d < today);
  return d;
}
