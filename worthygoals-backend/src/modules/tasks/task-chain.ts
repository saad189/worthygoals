import { ConflictException, NotFoundException } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import { Task } from 'src/database/models';
import { TaskRepeatFrequency, TaskStatus } from 'src/common/constants';
import { CRON_LOCK } from 'src/common/cron/run-exclusive';
import {
  addDays,
  addMonthsClamped,
  dueOnDay,
  isoWeekday,
  localDay,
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
 * delete/resume/rename/change of rhythm/second signing. Key it on the goal if
 * those ever queue up.
 */
export async function lockChains(em: EntityManager): Promise<void> {
  await em.query('SELECT pg_advisory_xact_lock($1, 0)', [
    CRON_LOCK.recurringTasks,
  ]);
}

/** A row is one too, and knows the days that were deleted. */
type Rhythm = Pick<Task, 'repeatFrequency' | 'repeatDays' | 'deletedDays'>;

/** Whether the calendar alone says which days it falls on. */
const isByDay = ({ repeatFrequency, repeatDays }: Rhythm): boolean =>
  repeatFrequency === TaskRepeatFrequency.DAILY || !!repeatDays?.length;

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

/**
 * The days that these rows know were deleted, null for none. The last two
 * before `day` as well: a flight west can bring those round again.
 */
export function deletedFrom(
  day: string,
  rows: Pick<Task, 'deletedDays'>[],
): string[] | null {
  const from = addDays(day, -2);
  const days = rows
    .flatMap((r) => r.deletedDays ?? [])
    .filter((d) => d >= from);
  return days.length ? [...new Set(days)].sort() : null;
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
    | 'deletedDays'
    | 'dueOn'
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
    deletedDays: deletedFrom(addDays(task.dueOn ?? dueOn, 1), [task]),
    occurrenceIndex: task.occurrenceIndex + 1,
    parentTaskId: task.id,
    ...dueOnDay(dueOn, timezone),
  };
}

/** The rows that follow `task` in its chain, oldest first. */
export function rowsAfter<T extends Pick<Task, 'id' | 'parentTaskId'>>(
  rows: T[],
  task: Pick<Task, 'id'>,
): T[] {
  const following = new Map(rows.map((r) => [r.parentTaskId, r]));
  const after: T[] = [];
  let row = following.get(task.id);
  for (; row; row = following.get(row.id)) after.push(row);
  return after;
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

/**
 * Whether nothing of a goal is left to do: all its tasks are given, and the
 * newest of every chain is a one-off that was done. Not one that was skipped:
 * that comes back as a new row. A missed day of a habit stays pending for
 * good, so once its day is over it does not count.
 */
export function nothingLeft(
  tasks: Pick<
    Task,
    'id' | 'parentTaskId' | 'status' | 'repeatFrequency' | 'dueOn'
  >[],
  today: string,
): boolean {
  const followed = new Set(tasks.map((t) => t.parentTaskId));
  const newest = tasks.filter((t) => !followed.has(t.id));
  return (
    newest.length > 0 &&
    newest.every(
      (t) =>
        t.status === TaskStatus.COMPLETED &&
        t.repeatFrequency === TaskRepeatFrequency.NONE,
    ) &&
    !tasks.some(
      (t) => t.status === TaskStatus.PENDING && t.dueOn && t.dueOn >= today,
    )
  );
}

/**
 * Caller system line for the weekly review when nothingLeft: the personas
 * demand more next week of a passport already renewed. A goal can be bigger
 * than its tasks ("Learn Spanish"), so it is not called reached.
 */
export const NOTHING_LEFT_LINE =
  'Everything the user set for this goal is done, and nothing of it is left. What the instructions and examples above say about more, about what comes next and about next week does not hold here. In your own voice, name what it was about, say that what they set for it is done, and close with one thought on having done it. Never call it progress, a start, a step or not enough, never ask for more of it or for what comes next, and never mention tomorrow or next week. What they set may be smaller than the goal they named, so never say that the whole goal is reached or a number in it met: "what you set for your Spanish is done", not "you learned Spanish".';

/**
 * The first day the task falls on from `day` on, `day` included. Never a day
 * that was deleted, but a one-off goes wherever it is put.
 */
export function firstDueOn(
  day: string,
  { repeatFrequency, repeatDays, deletedDays }: Rhythm,
): string {
  if (repeatFrequency === TaskRepeatFrequency.NONE) return day;
  const chosen =
    repeatFrequency === TaskRepeatFrequency.WEEKLY && repeatDays?.length
      ? repeatDays
      : null;
  let d = day;
  while (
    (chosen && !chosen.includes(isoWeekday(d))) ||
    deletedDays?.includes(d)
  )
    d = addDays(d, 1);
  return d;
}

// Steps from the parent's dueDate until the result is today or later, so a
// missed cron run catches up instead of leaving every later occurrence due
// in the past (and therefore never on the today screen).
// All in calendar days ("YYYY-MM-DD"), so DST and timezone changes can't
// drift it. `today` is the user's local day. A deleted day is passed over.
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
  } while (d < today || rhythm.deletedDays?.includes(d));
  return d;
}

/**
 * Changes how often a habit comes back, from the unanswered occurrence `task`
 * on. Days already answered or missed stay as they were. Call lockChains first.
 */
export async function changeRhythm(
  em: EntityManager,
  task: Pick<Task, 'id' | 'goalId'>,
  asked: { repeatFrequency?: unknown; repeatDays?: unknown },
  timezone: string,
): Promise<void> {
  const rows = await em.find(Task, {
    where: { goalId: task.goalId },
    // An answer landing meanwhile is waited for and seen, so it wins; one that
    // comes later waits for this. Without it a day just answered could be moved.
    lock: { mode: 'pessimistic_write' },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const edited = byId.get(task.id);
  if (!edited) throw new NotFoundException(`Task ${task.id} not found`);

  const rhythm = rhythmOf(
    asked.repeatFrequency ?? edited.repeatFrequency,
    asked.repeatDays === undefined ? edited.repeatDays : asked.repeatDays,
  );
  const present = rhythmOf(edited.repeatFrequency, edited.repeatDays);
  if (JSON.stringify(rhythm) === JSON.stringify(present)) return;
  if (edited.status !== TaskStatus.PENDING)
    throw new ConflictException(
      'This task is already answered, so how often it repeats is changed on the next one',
    );

  const today = localDay(timezone);
  const once = rhythm.repeatFrequency === TaskRepeatFrequency.NONE;
  // What is still to come, after the last answer. An overdue one-off is: the
  // hourly job moves it to today.
  let upcoming: Task[] = [];
  let newest = edited;
  const chain = [edited, ...rowsAfter(rows, edited)];
  for (const row of chain) {
    newest = row;
    if (row.status !== TaskStatus.PENDING) upcoming = [];
    else if (
      (row.dueOn ?? today) >= today ||
      row.repeatFrequency === TaskRepeatFrequency.NONE
    )
      upcoming.push(row);
  }

  const moveTo = async (row: Task, day: string) => {
    if (day !== row.dueOn)
      await em.update(Task, { id: row.id }, dueOnDay(day, timezone));
  };
  // Not a day that one of them is on all the same: a one-off was moved there,
  // and must not jump away.
  const deletedBut = (taken: (string | null | undefined)[]) =>
    deletedFrom(
      today,
      chain.map((r) => ({
        deletedDays: r.deletedDays?.filter((day) => !taken.includes(day)),
      })),
    );
  const placed = {
    ...rhythm,
    deletedDays: deletedBut(upcoming.map((r) => r.dueOn)),
  };
  const now: string[] = [];
  const [first, second] = upcoming;
  if (first) {
    let day = first.dueOn && first.dueOn > today ? first.dueOn : today;
    if (isByDay(rhythm)) {
      const free = [today];
      // Not on the day before it again: that one may be answered already.
      const before = byId.get(first.parentTaskId ?? '')?.dueOn;
      if (before) free.push(addDays(before, 1));
      day = free.sort().pop()!;
    }
    day = firstDueOn(day, placed);
    // The hourly job only makes the next one once the first one's day is here.
    const kept = once || day > today ? 1 : 2;
    const gone = upcoming.slice(kept).reverse();
    if (gone.length) await removeOccurrences(em, gone);
    newest = upcoming[kept - 1] ?? first;
    now.push(day);
    if (newest === second) now.push(nextDueOn(day, placed, today));
    await moveTo(first, day);
    if (newest === second) await moveTo(second, now[1]);
  }

  // The job rolls on from the newest, so that one always carries it. The open
  // days before do too, as they say when the task comes back; but not a "once",
  // which would bring every missed day back to today.
  const open: Task[] = [];
  if (!once) {
    let row: Task | undefined = newest;
    while (row) {
      if (row.status === TaskStatus.PENDING) open.push(row);
      row = byId.get(row.parentTaskId ?? '');
    }
  }
  await em.update(
    Task,
    { id: In([newest, ...open].map((r) => r.id)) },
    // Not undefined: that would leave the old days there.
    { ...rhythm, repeatDays: rhythm.repeatDays ?? null },
  );
  await em.update(Task, { id: newest.id }, { deletedDays: deletedBut(now) });
}
