import { Logger } from '@nestjs/common';
import {
  GoalStatus,
  TaskRepeatFrequency,
  TaskStatus,
} from 'src/common/constants';
import { Goal, Task } from 'src/database/models';
import { SafetyService } from 'src/core/safety/safety.service';
import { addDays, localDay } from 'src/common/timezone';
import { UpdateGoalDto } from '../../goals/dto/update-goal.dto';
import { GoalsService } from '../../goals/goals.service';
import { TasksService } from '../tasks.service';

/**
 * The habit as the user sees it, across everything that adds, moves or deletes
 * its occurrences: the real services over an in-memory task table.
 */
describe('a repeating habit', () => {
  const TZ = 'America/New_York';
  const DAY_1 = '2026-10-01';
  const { DAILY, NONE } = TaskRepeatFrequency;

  let rows: Task[];
  let goal: Goal;
  let seq: number;
  let sql: string[];
  let tasks: TasksService;
  let goals: GoalsService;

  const add = (row: Partial<Task>) => {
    const task = {
      id: String(++seq).padStart(36, '0'),
      goalId: 'g',
      title: goal.title,
      status: TaskStatus.PENDING,
      repeatFrequency: DAILY,
      occurrenceIndex: 0,
      createdAt: new Date(0),
      ...row,
    } as Task;
    rows.push(task);
    return task;
  };
  const matches = (row: Task, where: Record<string, any>) =>
    Object.entries(where).every(([key, want]) =>
      want?.value
        ? want.value.includes(row[key as keyof Task])
        : row[key as keyof Task] === want,
    );

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(); // no AI here
    jest.useFakeTimers();
    rows = [];
    sql = [];
    seq = 0;
    goal = {
      id: 'g',
      userId: 1,
      title: 'Run',
      status: GoalStatus.ACTIVE,
    } as Goal;
    // Reads hand out copies, as a database does.
    const find = (where: Record<string, any>) =>
      rows
        .filter((r) => matches(r, where))
        .sort((a, b) => b.occurrenceIndex - a.occurrenceIndex)
        .map((r) => ({ ...r }));
    const save = (row: Task) => {
      const old = rows.find((r) => r.id === row.id);
      return old ? Object.assign(old, row) : 'goalId' in row ? add(row) : row;
    };
    const remove = (gone: Task | Task[]) => {
      const ids = [gone].flat().map((t) => t.id);
      rows = rows.filter((r) => !ids.includes(r.id));
    };
    const update = (where: Record<string, any>, set: Partial<Task>) => {
      const hit = rows.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, set));
      return { affected: hit.length };
    };
    // Only the predicate that decides which occurrence rolls forward.
    const query = (text: string) => {
      sql.push(text);
      if (!text.includes('FROM tasks p')) return [];
      return rows
        .filter(
          (p) =>
            p.repeatFrequency !== NONE &&
            goal.status === GoalStatus.ACTIVE &&
            !rows.some((c) => c.parentTaskId === p.id),
        )
        .map((p) => ({ ...p, timezone: TZ }));
    };
    const repo: any = {
      find: ({ where }: any) => find(where),
      findOne: ({ where }: any) => find(where)[0] ?? null,
      existsBy: (where: any) => find(where).length > 0,
      create: (row: Task) => row,
      save: (row: Task) => save(row),
      insert: (list: Task[]) => list.forEach(add),
      update: (where: any, set: any) => update(where, set),
      remove: (gone: any) => remove(gone),
      query: (text: string) => query(text),
    };
    const em = {
      ...repo,
      withRepository: (r: unknown) => r,
      create: (_: unknown, row: Task) => row,
      find: (_: unknown, opts: any) => repo.find(opts),
      update: (_: unknown, where: any, set: any) => update(where, set),
    };
    repo.manager = { transaction: (cb: any) => cb(em) };
    const answers: any = {
      create: (a: unknown) => a,
      save: (a: unknown) => a,
    };
    const goalRepo: any = {
      manager: repo.manager,
      findOne: () => ({ ...goal }),
      merge: (g: Goal, dto: Partial<Goal>) => Object.assign(g, dto),
    };
    const users: any = {
      findByAccountSub: () => ({ id: 1, timezone: TZ }),
    };
    tasks = new TasksService(
      repo,
      answers,
      answers,
      goalRepo,
      users,
      new SafetyService(),
    );
    goals = new GoalsService(goalRepo, repo, users, {} as any);
  });
  afterEach(() => jest.useRealTimers());

  const goTo = (day: string) =>
    jest.setSystemTime(new Date(`${day}T16:00:00Z`));
  const hourly = async () => {
    // Three runs: enough for a fork to show itself.
    for (let i = 0; i < 3; i++) await tasks.materializeRecurringTasks();
  };
  const setGoal = async (dto: Partial<Goal>) => {
    await goals.update('g', 'sub', dto as UpdateGoalDto);
    Object.assign(goal, dto);
  };
  const on = (day: string) => rows.find((r) => r.dueOn === day)!;
  const complete = (day: string) =>
    tasks.complete('sub', on(day).id, { moodScore: 3 });
  const dueDays = () => rows.map((r) => r.dueOn).sort();

  it('resumes to one task a day after a completed and a missed day', async () => {
    goTo(DAY_1);
    add({ dueOn: DAY_1 });
    await hourly();
    await complete(DAY_1);
    goTo('2026-10-02'); // missed
    await hourly();
    goTo('2026-10-03');
    await hourly();
    await setGoal({ status: GoalStatus.PAUSED });
    await setGoal({ status: GoalStatus.ACTIVE });
    await hourly();
    goTo('2026-10-04');
    await hourly();

    expect(dueDays()).toEqual([
      DAY_1,
      '2026-10-03',
      '2026-10-04',
      '2026-10-05',
    ]);
  });

  it('resumed the day it was answered, waits for tomorrow', async () => {
    goTo(DAY_1);
    add({ dueOn: DAY_1 });
    await complete(DAY_1);
    await setGoal({ status: GoalStatus.PAUSED });
    await setGoal({ status: GoalStatus.ACTIVE });
    await hourly();
    expect(dueDays()).toEqual([DAY_1, '2026-10-02']);
  });

  it("resumes each of a goal's habits, not just the newest", async () => {
    goTo('2026-10-05');
    goal.status = GoalStatus.PAUSED;
    add({ title: 'Run', dueOn: DAY_1 });
    add({ title: 'Stretch', dueOn: '2026-10-02' });
    await setGoal({ status: GoalStatus.ACTIVE });
    expect(dueDays()).toEqual(['2026-10-05', '2026-10-05']);
  });

  it('a deleted day stays deleted and the habit goes on', async () => {
    goTo(DAY_1);
    add({ dueOn: DAY_1 });
    await hourly();
    goTo('2026-10-02');
    await hourly(); // the 3rd already exists
    await tasks.remove('sub', on('2026-10-02').id);
    await hourly();
    expect(dueDays()).toEqual([DAY_1, '2026-10-03']);
    goTo('2026-10-03');
    await hourly();
    expect(dueDays()).toEqual([DAY_1, '2026-10-03', '2026-10-04']);
  });

  it('deleting the newest day skips to the one after', async () => {
    goTo(DAY_1);
    add({ dueOn: DAY_1 });
    await hourly();
    await tasks.remove('sub', on('2026-10-02').id);
    await hourly();
    expect(dueDays()).toEqual([DAY_1, '2026-10-03']);
  });

  it("deleting a goal's only task leaves tomorrow's", async () => {
    goTo(DAY_1);
    add({ dueOn: DAY_1 });
    await tasks.remove('sub', on(DAY_1).id);
    expect(dueDays()).toEqual(['2026-10-02']);
  });

  it('a skipped day can still be completed, a completed one not skipped', async () => {
    goTo(DAY_1);
    add({ dueOn: DAY_1 });
    const explain = () =>
      tasks.explain('sub', on(DAY_1).id, { reason: 'forgot' as any });
    await explain();
    await complete(DAY_1);
    expect(on(DAY_1).status).toBe(TaskStatus.COMPLETED);
    await expect(explain()).rejects.toThrow('Task already answered');
    expect(on(DAY_1).status).toBe(TaskStatus.COMPLETED);
  });

  it('deleting a one-off just deletes it', async () => {
    goTo(DAY_1);
    add({ dueOn: DAY_1, repeatFrequency: NONE });
    await tasks.remove('sub', on(DAY_1).id);
    expect(rows).toEqual([]);
  });

  it.each([
    ['delete', () => tasks.remove('sub', rows[0].id)],
    ['resume', () => setGoal({ status: GoalStatus.ACTIVE })],
    ['rename', () => setGoal({ title: 'Jog' })],
    ['the hourly job', () => tasks.materializeRecurringTasks()],
  ])('%s takes the chain lock before anything else', async (name, act) => {
    goTo(DAY_1);
    if (name === 'resume') goal.status = GoalStatus.PAUSED;
    add({ dueOn: DAY_1 });
    await act();
    expect(sql[0]).toContain('pg_advisory_xact_lock');
  });

  describe('renaming the goal', () => {
    it('renames what is still to do under the old name, nothing else', async () => {
      goTo('2026-10-03');
      const missed = add({ dueOn: DAY_1 });
      const done = add({
        parentTaskId: missed.id,
        status: TaskStatus.COMPLETED,
      });
      const today = add({ parentTaskId: done.id });
      const custom = add({ title: 'Buy shoes', repeatFrequency: NONE });
      await setGoal({ title: 'Jog' });
      const title = (t: Task) => rows.find((r) => r.id === t.id)!.title;
      expect([missed, done, today, custom].map(title)).toEqual([
        'Jog',
        'Run',
        'Jog',
        'Buy shoes',
      ]);
    });

    it('reaches the next day when today is already answered', async () => {
      goTo(DAY_1);
      add({ dueOn: DAY_1 });
      await complete(DAY_1);
      await setGoal({ title: 'Jog' });
      await hourly();
      expect(rows.map((r) => [r.dueOn, r.title])).toEqual([
        [DAY_1, 'Run'],
        ['2026-10-02', 'Jog'],
      ]);
    });
  });

  it('never has two tasks on a day, or none to come, whatever the order', async () => {
    let state = 7;
    const pick = (n: number) => (state = (state * 48271) % 2147483647) % n; // seeded, so it repeats
    for (let run = 0; run < 40; run++) {
      rows = [];
      goal.status = GoalStatus.ACTIVE;
      let day = DAY_1;
      goTo(day);
      add({ dueOn: day });
      for (let step = 0; step < 40; step++) {
        const task = rows[pick(rows.length)];
        const open = task.status === TaskStatus.PENDING;
        const move = pick(7);
        if (move === 0) goTo((day = addDays(day, 1 + pick(3))));
        if (move === 1 && open)
          await tasks.complete('sub', task.id, { moodScore: 3 });
        if (move === 2 && open)
          await tasks.explain('sub', task.id, { reason: 'forgot' as any });
        if (move === 3) await tasks.remove('sub', task.id);
        if (move === 4) await setGoal({ status: GoalStatus.PAUSED });
        if (move === 5) await setGoal({ status: GoalStatus.ACTIVE });
        if (move === 6) await hourly();
        expect(new Set(dueDays()).size).toBe(rows.length);
      }
      await setGoal({ status: GoalStatus.ACTIVE });
      await hourly();
      expect(new Set(dueDays()).size).toBe(rows.length);
      expect(dueDays().at(-1)! > localDay(TZ)).toBe(true);
    }
  });
});
