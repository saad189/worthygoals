import { ConflictException, ForbiddenException, Logger } from '@nestjs/common';
import {
  GoalStatus,
  TaskRepeatFrequency,
  TaskStatus,
} from 'src/common/constants';
import { Goal, Task } from 'src/database/models';
import { SafetyService } from 'src/core/safety/safety.service';
import { addDays, isoWeekday, localDay } from 'src/common/timezone';
import { UpdateGoalDto } from '../../goals/dto/update-goal.dto';
import { GoalsService } from '../../goals/goals.service';
import { UpdateTaskDto } from '../dto/update-task.dto';
import { TasksService } from '../tasks.service';

/**
 * The habit as the user sees it, across everything that adds, moves or deletes
 * its occurrences: the real services over an in-memory task table.
 */
describe('a repeating habit', () => {
  let TZ: string;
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
    TZ = 'America/New_York';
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
    goals = new GoalsService(goalRepo, repo, users, {} as any, {} as any);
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
    [
      'a new rhythm',
      () => tasks.update('sub', rows[0].id, { repeatFrequency: NONE }),
    ],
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

  // Oct 1 2026 is a Thursday.
  describe('on chosen weekdays', () => {
    const TUE_THU = {
      repeatFrequency: TaskRepeatFrequency.WEEKLY,
      repeatDays: [2, 4],
    };

    it('comes twice a week for a month, through a missed run, a skip and a delete', async () => {
      goTo(DAY_1);
      add({ dueOn: DAY_1, ...TUE_THU });
      for (let day = DAY_1; day <= '2026-11-05'; day = addDays(day, 1)) {
        goTo(day);
        // The API is down from the 7th to the 14th: the 13th is never made.
        if (day >= '2026-10-07' && day <= '2026-10-14') continue;
        await hourly();
        if (day === '2026-10-20')
          await tasks.explain('sub', on(day).id, { reason: 'forgot' as any });
        if (day === '2026-10-22') await tasks.remove('sub', on(day).id);
      }
      expect(dueDays()).toEqual([
        DAY_1,
        '2026-10-06',
        '2026-10-08',
        '2026-10-15',
        '2026-10-20',
        // the 22nd was deleted, after the 27th was there
        '2026-10-27',
        '2026-10-29',
        '2026-11-03',
        '2026-11-05',
        '2026-11-10',
      ]);
      expect(rows.every((r) => r.repeatDays === TUE_THU.repeatDays)).toBe(true);
      // Each at its own midnight: New York went from -4 to -5 on Nov 1.
      expect(on('2026-10-29').dueDate).toEqual(new Date('2026-10-29T04:00Z'));
      expect(on('2026-11-03').dueDate).toEqual(new Date('2026-11-03T05:00Z'));
    });

    it('deleting the newest skips to the chosen day after it', async () => {
      goTo(DAY_1);
      add({ dueOn: DAY_1, ...TUE_THU });
      await tasks.remove('sub', on(DAY_1).id);
      expect(dueDays()).toEqual(['2026-10-06']);
      await tasks.remove('sub', on('2026-10-06').id);
      expect(dueDays()).toEqual(['2026-10-08']);
    });

    it.each([
      ['a Friday', '2026-10-16', '2026-10-20'],
      ['a Tuesday', '2026-10-20', '2026-10-20'],
    ])(
      'resumed on %s, waits for the next chosen day',
      async (_day, resumed, due) => {
        goTo(DAY_1);
        add({ dueOn: DAY_1, ...TUE_THU });
        add({ title: 'Stretch', dueOn: DAY_1, ...TUE_THU });
        await complete(DAY_1);
        await setGoal({ status: GoalStatus.PAUSED });
        goTo(resumed);
        await hourly();
        expect(rows).toHaveLength(2); // paused: nothing grows
        await setGoal({ status: GoalStatus.ACTIVE });
        // One answered, so its next one is made; one not, so it is moved.
        expect(dueDays()).toEqual([DAY_1, due, due]);
      },
    );

    it('keeps its days when the goal is renamed', async () => {
      goTo(DAY_1);
      add({ dueOn: DAY_1, ...TUE_THU });
      await complete(DAY_1);
      await setGoal({ title: 'Swim' });
      expect(on('2026-10-06')).toMatchObject({ title: 'Swim', ...TUE_THU });
    });

    // Auckland's clocks go forward on Sep 27 2026, New York's back on Nov 1.
    it.each([
      ['Pacific/Auckland', '2026-09-22', '2026-10-08'],
      ['Pacific/Honolulu', '2026-09-22', '2026-10-08'],
      ['America/New_York', '2026-10-27', '2026-11-12'],
    ])(
      'has one task on each chosen day of the user, run every hour in %s',
      async (zone, first, last) => {
        TZ = zone;
        add({ dueOn: first, ...TUE_THU });
        for (
          let at = Date.parse(`${first}T12:00:00Z`);
          localDay(TZ, new Date(at)) <= last;
          at += 3_600_000
        ) {
          jest.setSystemTime(at);
          await hourly();
          const today = localDay(TZ);
          expect(rows.filter((r) => r.dueOn === today)).toHaveLength(
            TUE_THU.repeatDays.includes(isoWeekday(today)) ? 1 : 0,
          );
        }
        expect(new Set(dueDays()).size).toBe(rows.length);
        for (const { dueOn, dueDate } of rows.slice(1))
          expect(
            dueDate!.toLocaleString('sv-SE', { timeZone: TZ }), // YYYY-MM-DD HH:mm:ss
          ).toBe(`${dueOn} 00:00:00`);
      },
    );

    it('neither doubles nor loses a day when the user flies a day back', async () => {
      TZ = 'Pacific/Auckland';
      jest.setSystemTime(new Date('2026-10-05T20:00:00Z')); // Tue there
      add({ dueOn: '2026-10-06', ...TUE_THU });
      await hourly();
      TZ = 'Pacific/Honolulu'; // Mon there
      for (let i = 0; i < 4; i++) {
        await hourly();
        jest.setSystemTime(Date.now() + 86_400_000);
      }
      expect(dueDays()).toEqual(['2026-10-06', '2026-10-08', '2026-10-13']);
    });
  });

  // Oct 1 2026 is a Thursday.
  describe('changing how often', () => {
    const { WEEKLY, MONTHLY } = TaskRepeatFrequency;
    const weekly = (...repeatDays: number[]) => ({
      repeatFrequency: WEEKLY,
      repeatDays,
    });
    const change = (day: string, dto: UpdateTaskDto) =>
      tasks.update('sub', on(day).id, dto);
    /** The days it comes up from now on, `n` days ahead, none of them answered. */
    const after = async (n: number) => {
      for (let i = 0; i < n; i++) {
        await hourly();
        await tasks.carryOverOneOffs();
        goTo(addDays(localDay(TZ), 1));
      }
      expect(new Set(dueDays()).size).toBe(rows.length);
      expect(new Set(rows.map((r) => r.parentTaskId)).size).toBe(rows.length);
      return dueDays();
    };
    beforeEach(async () => {
      goTo('2026-09-30');
      add({ dueOn: '2026-09-30' });
      await hourly();
      await complete('2026-09-30');
      goTo(DAY_1);
      await hourly(); // today's and tomorrow's are there
    });

    it.each<[string, UpdateTaskDto, string[]]>([
      // Off today, on purpose.
      ['Mon and Wed', weekly(1, 3), ['2026-10-05', '2026-10-07']],
      ['Mon and Thu', weekly(1, 4), [DAY_1, '2026-10-05', '2026-10-08']],
      ['every 7 days', { repeatFrequency: WEEKLY }, [DAY_1, '2026-10-08']],
      ['monthly', { repeatFrequency: MONTHLY }, [DAY_1, '2026-11-01']],
      ['once', { repeatFrequency: NONE }, [DAY_1]],
    ])('from daily to %s', async (_name, dto, days) => {
      expect(await change(DAY_1, dto)).toMatchObject({
        repeatFrequency: dto.repeatFrequency,
        repeatDays: dto.repeatDays ?? null,
        dueOn: days[0],
      });
      expect(dueDays().slice(1)).toEqual(
        days.slice(0, days[0] > DAY_1 ? 1 : 2),
      );
      if (dto.repeatFrequency !== NONE)
        expect((await after(6)).slice(1)).toEqual(days);
    });

    it('keeps the answered day, and does not ask for it twice', async () => {
      await complete(DAY_1);
      await change('2026-10-02', weekly(1, 4));
      expect(on(DAY_1)).toMatchObject({
        status: TaskStatus.COMPLETED,
        repeatFrequency: DAILY,
      });
      await expect(change(DAY_1, weekly(2))).rejects.toThrow(ConflictException);
      expect(await after(6)).toEqual([
        '2026-09-30',
        DAY_1,
        '2026-10-05',
        '2026-10-08',
      ]);
    });

    it('starts today when a weekly one becomes daily', async () => {
      await change(DAY_1, weekly(5));
      expect(dueDays()).toEqual(['2026-09-30', '2026-10-02']);
      await change('2026-10-02', weekly(1, 2, 3, 4, 5, 6, 7));
      expect(on(DAY_1)).toMatchObject({
        repeatFrequency: DAILY,
        repeatDays: null,
        dueDate: new Date('2026-10-01T04:00Z'),
      });
      expect(await after(2)).toEqual([
        '2026-09-30',
        DAY_1,
        '2026-10-02',
        '2026-10-03',
      ]);
    });

    it('from a missed day on, which stays where it was', async () => {
      goTo('2026-10-02');
      await hourly();
      await change(DAY_1, weekly(1));
      expect(dueDays()).toEqual(['2026-09-30', DAY_1, '2026-10-05']);
      // It says when the habit comes back, so it has to know.
      expect(on(DAY_1)).toMatchObject(weekly(1));
    });

    it('set to once, leaves the missed days in the past', async () => {
      goTo('2026-10-02');
      await hourly();
      await change('2026-10-02', { repeatFrequency: NONE });
      expect(on(DAY_1).repeatFrequency).toBe(DAILY);
      expect(on('2026-10-02').repeatFrequency).toBe(NONE);
      await hourly();
      expect(dueDays()).toEqual(['2026-09-30', DAY_1, '2026-10-02']);
    });

    // The day before it still repeats, and would have been the newest.
    it.each([
      ['open', []],
      ['done', [DAY_1]],
    ])('set to once and then deleted (%s), is over', async (_, answered) => {
      await change(DAY_1, { repeatFrequency: NONE });
      for (const day of answered) await complete(day);
      await tasks.remove('sub', on(DAY_1).id);
      expect(await after(3)).toEqual(['2026-09-30']);
      expect(on('2026-09-30').status).toBe(TaskStatus.COMPLETED);
    });

    it('set to once and deleted, takes the missed days with it', async () => {
      goTo('2026-10-03');
      await hourly(); // the 1st and the 2nd were missed
      await change('2026-10-03', { repeatFrequency: NONE });
      const findOne = jest.spyOn((tasks as any).taskRepo, 'findOne');
      await tasks.remove('sub', on('2026-10-03').id);
      expect(await after(3)).toEqual(['2026-09-30']);
      // The one deleted and the three before it: an answer may be landing.
      const lock = { mode: 'pessimistic_write' };
      expect(
        findOne.mock.calls.filter(([o]: any) => o.lock?.mode === lock.mode),
      ).toHaveLength(4);
    });

    it('set to once tomorrow and deleted, still has today', async () => {
      await change('2026-10-02', { repeatFrequency: NONE });
      await tasks.remove('sub', on('2026-10-02').id);
      expect(dueDays()).toEqual(['2026-09-30', DAY_1]);
      expect(on(DAY_1)).toMatchObject({
        status: TaskStatus.PENDING,
        repeatFrequency: NONE,
      });
      await complete(DAY_1);
      expect(await after(3)).toEqual(['2026-09-30', DAY_1]);
    });

    // The 1st is a Thursday.
    it.each<[string, string[], string, string, UpdateTaskDto, string[]]>([
      ['today', [], DAY_1, '2026-10-02', weekly(1, 4), ['2026-10-05']],
      [
        'tomorrow, today done',
        [DAY_1],
        '2026-10-02',
        '2026-10-03',
        weekly(1, 5),
        [DAY_1, '2026-10-05'],
      ],
      [
        'tomorrow, today open',
        [],
        '2026-10-02',
        DAY_1,
        weekly(1, 4, 5),
        [DAY_1, '2026-10-05'],
      ],
      [
        'tomorrow, where today would move to',
        [],
        '2026-10-02',
        DAY_1,
        weekly(5, 6),
        ['2026-10-03', '2026-10-09'],
      ],
    ])(
      'does not bring back %s once deleted',
      async (_name, done, deleted, day, dto, days) => {
        for (const d of done) await complete(d);
        await tasks.remove('sub', on(deleted).id);
        await change(day, dto);
        expect(await after(4)).toEqual(['2026-09-30', ...days]);
      },
    );

    // The 5th is a Monday, days ahead: the hourly job is the one to reach it.
    describe('with a day further ahead deleted', () => {
      const newest = () => dueDays().at(-1)!;
      const daily = { repeatFrequency: DAILY };
      const deleteMonday = async () => {
        await change(DAY_1, weekly(1));
        await tasks.remove('sub', on('2026-10-05').id);
      };

      it.each<[string, UpdateTaskDto[]]>([
        ['daily', []],
        ['Mon and Sat, then daily', [weekly(1, 6)]],
        ['monthly, and back to daily', [{ repeatFrequency: MONTHLY }]],
        ['once, and back to daily', [{ repeatFrequency: NONE }]],
      ])('made %s, passes that day over', async (_, between) => {
        await deleteMonday();
        for (const dto of [...between, daily]) await change(newest(), dto);
        expect(await after(6)).toEqual([
          '2026-09-30',
          DAY_1,
          '2026-10-02',
          '2026-10-03',
          '2026-10-04',
          '2026-10-06',
          '2026-10-07',
        ]);
      });

      it('passes two of them over', async () => {
        await change(DAY_1, weekly(1, 2));
        await tasks.remove('sub', on('2026-10-05').id);
        await tasks.remove('sub', on('2026-10-06').id);
        await change(newest(), daily);
        expect((await after(6)).slice(-2)).toEqual([
          '2026-10-04',
          '2026-10-07',
        ]);
      });

      it.each([
        ['open', [], ['2026-10-06']],
        ['done', [DAY_1, '2026-10-02'], [DAY_1, '2026-10-02', '2026-10-06']],
      ])('resumed on that day (%s), waits one more', async (_, done, days) => {
        await deleteMonday();
        await change(newest(), daily);
        await hourly();
        for (const day of done) await complete(day);
        await setGoal({ status: GoalStatus.PAUSED });
        goTo('2026-10-05');
        await setGoal({ status: GoalStatus.ACTIVE });
        expect(dueDays()).toEqual(['2026-09-30', ...days]);
      });

      it('keeps it through more deletes, of the newest one or not', async () => {
        await deleteMonday();
        await change(newest(), daily);
        await tasks.remove('sub', on(DAY_1).id); // the 2nd is there already
        expect(on('2026-10-02').deletedDays).toEqual([DAY_1, '2026-10-05']);
        await tasks.remove('sub', on('2026-10-02').id);
        expect(on('2026-10-03').deletedDays).toEqual([
          DAY_1,
          '2026-10-02',
          '2026-10-05',
        ]);
        // Those over for more than two days are forgotten.
        goTo('2026-10-03');
        await tasks.remove('sub', on('2026-10-03').id);
        expect(on('2026-10-04').deletedDays).toEqual([
          DAY_1,
          '2026-10-02',
          '2026-10-03',
          '2026-10-05',
        ]);
        expect(await after(2)).toEqual([
          '2026-09-30',
          '2026-10-04',
          '2026-10-06',
        ]);
        goTo('2026-10-06');
        await hourly();
        expect(on('2026-10-07').deletedDays).toEqual(['2026-10-05']);
        goTo('2026-10-07');
        await hourly();
        expect(on('2026-10-08').deletedDays).toBeNull();
      });
    });

    it('does not bring back today or tomorrow, deleted in either order', async () => {
      await tasks.remove('sub', on('2026-10-02').id);
      await tasks.remove('sub', on(DAY_1).id); // the 3rd follows both
      await change('2026-10-03', weekly(4, 5));
      expect(dueDays()).toEqual(['2026-09-30', '2026-10-08']);
    });

    // Past midnight in London, that day is not over yet in New York.
    it('does not bring one back that a flight west brings round again', async () => {
      TZ = 'Europe/London';
      rows = [];
      goTo(DAY_1);
      add({ dueOn: DAY_1 });
      await hourly();
      await tasks.remove('sub', on(DAY_1).id);
      jest.setSystemTime(new Date(`${DAY_1}T23:10:00Z`));
      await hourly();
      await tasks.remove('sub', on('2026-10-02').id);
      TZ = 'America/New_York';
      await change('2026-10-03', weekly(1, 2, 3, 4, 5));
      expect(dueDays()).toEqual(['2026-10-05']);
    });

    // The night moves a one-off on to it: it may stay there, not come back.
    it('does not bring one back that a one-off stood on for a while', async () => {
      await tasks.remove('sub', on('2026-10-02').id);
      await change(DAY_1, { repeatFrequency: NONE });
      on(DAY_1).dueOn = '2026-10-02';
      goTo('2026-10-02');
      await change('2026-10-02', weekly(6));
      await change('2026-10-03', { repeatFrequency: DAILY });
      expect(dueDays()).toEqual(['2026-09-30', '2026-10-03']);
    });

    it('set to once, its last day deleted, then daily: not that day', async () => {
      await change('2026-10-02', { repeatFrequency: NONE });
      await tasks.remove('sub', on('2026-10-02').id);
      await change(DAY_1, { repeatFrequency: DAILY });
      expect(await after(1)).toEqual(['2026-09-30', DAY_1, '2026-10-03']);
    });

    it('renamed with tomorrow deleted, goes on the day after', async () => {
      await tasks.remove('sub', on('2026-10-02').id);
      await change(DAY_1, { repeatFrequency: NONE });
      await change(DAY_1, { repeatFrequency: DAILY });
      await complete(DAY_1);
      await setGoal({ title: 'Jog' });
      expect(dueDays()).toEqual(['2026-09-30', DAY_1, '2026-10-03']);
    });

    // "Not today" says it is back tomorrow, and the night moves it to today.
    it.each([
      [
        'put off',
        () => tasks.explain('sub', on(DAY_1).id, { reason: 'forgot' as any }),
        [DAY_1, '2026-10-02'],
      ],
      [
        'carried over', // the table here has no rows for that job
        () => Object.assign(on(DAY_1), { dueOn: '2026-10-02' }),
        ['2026-10-02'],
      ],
      [
        'resumed',
        async () => {
          await setGoal({ status: GoalStatus.PAUSED });
          goTo('2026-10-02');
          await setGoal({ status: GoalStatus.ACTIVE });
        },
        ['2026-10-02'],
      ],
    ])(
      'a one-off %s goes on a deleted day, and stays there',
      async (_, act, days) => {
        await tasks.remove('sub', on('2026-10-02').id);
        await change(DAY_1, { repeatFrequency: NONE });
        await act();
        goTo('2026-10-02');
        expect(dueDays()).toEqual(['2026-09-30', ...days]);
        await change('2026-10-02', { repeatFrequency: DAILY });
        expect(dueDays()).toEqual(['2026-09-30', ...days]);
      },
    );

    it.each([
      ['deleted today, starts tomorrow', DAY_1, '2026-10-02'],
      ['not due yet, starts today', '2026-10-20', DAY_1],
    ])('a monthly one %s when it becomes daily', async (_, dueOn, start) => {
      rows = [];
      add({ dueOn, repeatFrequency: MONTHLY });
      if (dueOn === DAY_1) await tasks.remove('sub', on(DAY_1).id);
      await change(dueDays()[0]!, { repeatFrequency: DAILY });
      expect(dueDays()[0]).toBe(start);
    });

    // The 28th to the 31st of a month all lead to February 28.
    it.each([
      ['28th', '2027-01-28', '2027-01-28', '2027-01-29'],
      ['30th, the day after', '2027-01-30', '2027-01-31', '2027-01-31'],
      ['30th of March', '2027-03-30', '2027-03-30', '2027-03-31'],
    ])('a monthly one of the %s skips no day', async (_, dueOn, day, next) => {
      rows = [];
      goTo(dueOn);
      add({ dueOn, repeatFrequency: MONTHLY });
      await hourly();
      goTo(day);
      if (day !== dueOn) await complete(dueOn);
      await change(day === dueOn ? dueOn : dueDays()[1]!, {
        repeatFrequency: DAILY,
      });
      expect(dueDays()).toEqual([dueOn, next]);
    });

    it('a monthly one deleted on the 30th starts on the 31st', async () => {
      rows = [];
      goTo('2027-03-30');
      add({ dueOn: '2027-03-30', repeatFrequency: MONTHLY });
      await tasks.remove('sub', on('2027-03-30').id);
      await change('2027-04-30', { repeatFrequency: DAILY });
      expect(dueDays()).toEqual(['2027-03-31']);
    });

    // The row before is a daily one: monthly never led from there to today.
    it.each<[string, UpdateTaskDto, string]>([
      ['daily', { repeatFrequency: DAILY }, '2026-10-02'],
      ['Thu and Sat', weekly(4, 6), '2026-10-03'],
    ])(
      'made monthly, deleted, then %s, leaves that day out',
      async (_, dto, start) => {
        await change(DAY_1, { repeatFrequency: MONTHLY });
        await tasks.remove('sub', on(DAY_1).id);
        await change('2026-11-01', dto);
        expect(dueDays()).toEqual(['2026-09-30', start]);
      },
    );

    // Done on Sep 4, resumed on Oct 10, that one deleted: Nov 4 is no day of it.
    it('starts on a day that only a pause ago would have been one', async () => {
      rows = [];
      goTo('2026-11-04');
      const done = add({
        dueOn: '2026-09-04',
        repeatFrequency: MONTHLY,
        status: TaskStatus.COMPLETED,
      });
      add({
        dueOn: '2026-11-10',
        repeatFrequency: MONTHLY,
        parentTaskId: done.id,
        occurrenceIndex: 1,
      });
      await change('2026-11-10', weekly(3));
      expect(dueDays()).toEqual(['2026-09-04', '2026-11-04']);
    });

    // Deleted Friday; Tuesday was never a day of it.
    it('starts on a day it did not have before, deleted ones or not', async () => {
      rows = [];
      goTo('2026-10-06');
      add({ dueOn: '2026-10-09', ...weekly(1, 5) });
      await tasks.remove('sub', on('2026-10-09').id);
      await change('2026-10-12', { repeatFrequency: DAILY });
      expect(dueDays()[0]).toBe('2026-10-06');
    });

    it('makes an overdue one-off a habit from today', async () => {
      rows = [];
      add({ dueOn: '2026-09-28', repeatFrequency: NONE });
      await change('2026-09-28', { repeatFrequency: DAILY });
      expect(await after(1)).toEqual([DAY_1, '2026-10-02']);
    });

    it('gives a one-off that was carried over a day of its own', async () => {
      rows = [];
      add({ dueOn: DAY_1, repeatFrequency: NONE, carriedOver: true });
      await change(DAY_1, weekly(5));
      expect(on('2026-10-02').carriedOver).toBe(false);
      rows = [];
      add({ dueOn: DAY_1, repeatFrequency: NONE, carriedOver: true });
      await change(DAY_1, { dueDate: '2026-10-08T16:00:00Z' });
      expect(on('2026-10-08').carriedOver).toBe(false);
    });

    it('carries on from the newest one when that is answered', async () => {
      await complete('2026-10-02'); // a day ahead: the user flew west
      await change(DAY_1, weekly(1));
      expect(await after(5)).toEqual([
        '2026-09-30',
        DAY_1,
        '2026-10-02',
        '2026-10-05',
        '2026-10-12',
      ]);
    });

    it('adds and loses nothing when saved again or changed back', async () => {
      const before = rows.map((r) => ({ ...r }));
      await change(DAY_1, { repeatFrequency: DAILY });
      await change('2026-09-30', { repeatFrequency: DAILY });
      expect(rows).toEqual(before);
      await change(DAY_1, weekly(4, 5));
      const twice = rows.map((r) => ({ ...r }));
      await change(DAY_1, weekly(4, 5));
      await change(DAY_1, { repeatFrequency: WEEKLY }); // the days left out
      expect(rows).toEqual(twice);
      await change(DAY_1, { repeatFrequency: DAILY });
      expect(dueDays()).toEqual(before.map((r) => r.dueOn));
    });

    it('takes the new name along', async () => {
      await change(DAY_1, { title: 'Swim', ...weekly(1) });
      expect(on('2026-10-05').title).toBe('Swim');
      // An answered one can still be renamed.
      await change('2026-09-30', { title: 'Jog', repeatFrequency: DAILY });
      expect(on('2026-09-30').title).toBe('Jog');
    });

    it('does not wake a paused goal up', async () => {
      await setGoal({ status: GoalStatus.PAUSED });
      await change(DAY_1, weekly(1));
      expect(await after(6)).toEqual(['2026-09-30', '2026-10-05']);
      await setGoal({ status: GoalStatus.ACTIVE }); // on the 7th
      expect(dueDays()).toEqual(['2026-09-30', '2026-10-12']);
    });

    it('waits for an answer that is landing, so that one wins', async () => {
      const find = jest.spyOn((tasks as any).taskRepo, 'find');
      await change(DAY_1, weekly(1));
      expect(find).toHaveBeenCalledWith(
        expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
      );
    });

    it("leaves someone else's alone", async () => {
      goal.userId = 2;
      const before = rows.map((r) => ({ ...r }));
      await expect(change(DAY_1, weekly(1))).rejects.toThrow(
        ForbiddenException,
      );
      expect(rows).toEqual(before);
    });

    // Saving the row as it was read put the old day and rhythm back.
    it('is not undone by a rename that was already on its way', async () => {
      const users = (tasks as any).usersService;
      const { findByAccountSub } = users;
      users.findByAccountSub = async () => {
        users.findByAccountSub = findByAccountSub;
        await change(DAY_1, weekly(1));
        return findByAccountSub();
      };
      await change(DAY_1, { title: 'Swim' });
      expect(on('2026-10-05')).toMatchObject({ title: 'Swim', ...weekly(1) });
    });

    // A skip read it as a one-off, and its change to daily landed first: the
    // one-off's retry would be the newest, and end the habit.
    it('is not ended by a skip that was already on its way', async () => {
      rows = [];
      const once = add({ dueOn: DAY_1, repeatFrequency: NONE });
      const users = (tasks as any).usersService;
      const find = users.findByAccountSub;
      users.findByAccountSub = () => {
        once.repeatFrequency = DAILY;
        return find();
      };
      await tasks.explain('sub', once.id, { reason: 'forgot' as any });
      expect(await after(1)).toEqual([DAY_1, '2026-10-02']);
      expect(rows.every((r) => r.repeatFrequency === DAILY)).toBe(true);
    });
  });

  it.each([
    ['daily', { repeatFrequency: DAILY }],
    [
      'Tue and Thu',
      { repeatFrequency: TaskRepeatFrequency.WEEKLY, repeatDays: [2, 4] },
    ],
  ])(
    '%s: never two tasks on a day, a deleted one back, or none to come, whatever the order',
    async (_name, rhythm) => {
      let state = 7;
      const pick = (n: number) => (state = (state * 48271) % 2147483647) % n; // seeded, so it repeats
      for (let run = 0; run < 40; run++) {
        rows = [];
        goal.status = GoalStatus.ACTIVE;
        let day = DAY_1;
        const deleted = new Set<string>(); // not yet over when they were
        const expectNoneBack = () => {
          expect(dueDays().filter((d) => deleted.has(d!))).toEqual([]);
          // Nor is a day left out that nobody deleted.
          const known = rows.flatMap((r) => r.deletedDays ?? []);
          expect(known.filter((d) => !deleted.has(d))).toEqual([]);
        };
        goTo(day);
        add({ dueOn: day, ...rhythm });
        for (let step = 0; step < 40; step++) {
          const task = rows[pick(rows.length)];
          const open = task.status === TaskStatus.PENDING;
          const move = pick(8);
          if (move === 0) goTo((day = addDays(day, 1 + pick(3))));
          if (move === 1 && open)
            await tasks.complete('sub', task.id, { moodScore: 3 });
          if (move === 2 && open)
            await tasks.explain('sub', task.id, { reason: 'forgot' as any });
          if (move === 3) {
            // One just over counts too: a flight west brings it round again.
            if (task.dueOn! >= addDays(localDay(TZ), -2))
              deleted.add(task.dueOn!);
            await tasks.remove('sub', task.id);
          }
          if (move === 4) await setGoal({ status: GoalStatus.PAUSED });
          if (move === 5) await setGoal({ status: GoalStatus.ACTIVE });
          if (move === 6) await hourly();
          if (move === 7 && open)
            await tasks.update(
              'sub',
              task.id,
              [
                { repeatFrequency: DAILY },
                {
                  repeatFrequency: TaskRepeatFrequency.WEEKLY,
                  repeatDays: [2, 4],
                },
                { repeatFrequency: TaskRepeatFrequency.WEEKLY },
                { repeatFrequency: TaskRepeatFrequency.MONTHLY },
              ][pick(4)],
            );
          expect(new Set(dueDays()).size).toBe(rows.length);
          expectNoneBack();
        }
        await setGoal({ status: GoalStatus.ACTIVE });
        await hourly();
        expectNoneBack();
        expect(new Set(dueDays()).size).toBe(rows.length);
        expect(dueDays().at(-1)! > localDay(TZ)).toBe(true);
      }
    },
  );
});
