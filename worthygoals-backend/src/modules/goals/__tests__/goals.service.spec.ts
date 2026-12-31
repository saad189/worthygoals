import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  GoalCategory,
  GoalStatus,
  TaskRepeatFrequency,
  TaskStatus,
} from 'src/common/constants';
import { Goal, Task } from 'src/database/models';
import { AiGatewayService } from 'src/core/ai/gateway/ai-gateway.service';
import { SafetyService } from 'src/core/safety/safety.service';
import { GoalsService, toProposal } from '../goals.service';
import { UsersService } from '../../users/users.service';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { localDay } from 'src/common/timezone';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { CreateGoalDto } from '../dto/create-goal.dto';
import { UpdateGoalDto } from '../dto/update-goal.dto';

const USER_ID = 1;
const USER_SUB = 'cognito-sub-abc';

const makeGoal = (overrides: Partial<Goal> = {}): Goal =>
  ({
    id: 'goal-uuid-1',
    userId: USER_ID,
    mentorId: undefined,
    title: 'Test Goal',
    description: undefined,
    category: GoalCategory.POWER,
    status: GoalStatus.ACTIVE,
    costText: undefined,
    benefitText: undefined,
    failureText: undefined,
    deadline: undefined,
    repeatRule: undefined,
    stakeAmount: undefined,
    imageUri: undefined,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  }) as Goal;

describe('GoalsService', () => {
  let service: GoalsService;
  let repo: {
    create: jest.Mock;
    save: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
    merge: jest.Mock;
    remove: jest.Mock;
    manager: { transaction: jest.Mock; existsBy: jest.Mock };
  };
  let taskRepo: {
    create: jest.Mock;
    save: jest.Mock;
    find: jest.Mock;
    remove: jest.Mock;
    update: jest.Mock;
  };
  let usersService: { findByAccountSub: jest.Mock };
  let gateway: { chat: jest.Mock };
  // The insert of a goal that came with an id: the ids of the rows it made.
  let insertGoal: jest.Mock;
  // What the two below keep out of the way: a doubled goal, the hourly job.
  let orIgnore: jest.Mock;
  let query: jest.Mock;

  beforeEach(async () => {
    insertGoal = jest.fn();
    orIgnore = jest.fn();
    query = jest.fn();
    repo = {
      create: jest.fn(),
      save: jest.fn(),
      find: jest.fn(),
      findOne: jest.fn(),
      merge: jest.fn(),
      remove: jest.fn(),
      // create() runs inside a transaction; route the manager back to the
      // repo mocks so the assertions below still see each write.
      manager: {
        existsBy: jest.fn().mockResolvedValue(true),
        transaction: jest.fn((cb: (em: unknown) => unknown) =>
          cb({
            create: (entity: unknown, x: unknown) =>
              entity === Goal ? repo.create(x) : taskRepo.create(x),
            save: (x: Record<string, unknown>) =>
              'goalId' in x ? taskRepo.save(x) : repo.save(x),
            find: (_: unknown, opts: unknown) => taskRepo.find(opts),
            remove: (x: unknown) => taskRepo.remove(x),
            update: (_: unknown, where: unknown, set: unknown) =>
              taskRepo.update(where, set),
            query, // lockChains
            findOne: (_: unknown, opts: unknown) => repo.findOne(opts),
            createQueryBuilder: () => {
              const qb: Record<string, unknown> = {
                values: (x: unknown) => ((qb.row = x), qb),
                execute: async () => ({ raw: await insertGoal(qb.row) }),
              };
              for (const k of ['insert', 'into', 'returning']) qb[k] = () => qb;
              qb.orIgnore = () => (orIgnore(), qb);
              return qb;
            },
          }),
        ),
      },
    };
    taskRepo = {
      create: jest.fn((x) => x),
      save: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
      remove: jest.fn(),
      update: jest.fn(),
    };
    usersService = {
      findByAccountSub: jest.fn().mockResolvedValue({ id: USER_ID }),
    };
    gateway = { chat: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GoalsService,
        { provide: getRepositoryToken(Goal), useValue: repo },
        { provide: getRepositoryToken(Task), useValue: taskRepo },
        { provide: UsersService, useValue: usersService },
        { provide: AiGatewayService, useValue: gateway },
        SafetyService,
      ],
    }).compile();

    service = module.get<GoalsService>(GoalsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('propose', () => {
    it('answers a crisis with the resources and never calls the model', async () => {
      const raw = 'I don’t want to be here anymore';
      const result = await service.propose(USER_SUB, { raw });
      // The gateway is what meters, logs and samples a call.
      expect(gateway.chat).not.toHaveBeenCalled();
      expect(result.safetyFlag).toBe(true);
      expect(result.crisisResponse).toContain('988');
      // An app that knows nothing of the flag still gets a title it can show.
      expect(JSON.parse(JSON.stringify(result))).toEqual({
        title: raw,
        safetyFlag: true,
        crisisResponse: result.crisisResponse,
      });
    });

    it.each([
      'I want to kill it at work',
      'Stop killing time on my phone',
      'Run a marathon or die trying',
    ])('still drafts "%s"', async (raw) => {
      gateway.chat.mockResolvedValue({ text: '{"title":"A goal"}' });
      const result = await service.propose(USER_SUB, { raw });
      expect(result.title).toBe('A goal');
      expect(result).not.toHaveProperty('safetyFlag');
    });

    it('calls gateway and returns parsed proposal', async () => {
      const proposal = {
        title: 'Run a half-marathon',
        costText: 'Hours of training',
        benefitText: 'Improved fitness',
        failureText: 'Missed race window',
        deadline: '2026-10-01',
        repeatRule: { frequency: 'weekly' },
        category: GoalCategory.POWER,
      };
      gateway.chat.mockResolvedValue({ text: JSON.stringify(proposal) });

      const result = await service.propose(USER_SUB, {
        raw: 'I want to run a half-marathon by October',
      });

      expect(gateway.chat).toHaveBeenCalledWith(
        expect.objectContaining({ feature: 'goal_propose', quality: 'high' }),
      );
      expect(result.title).toBe('Run a half-marathon');
      expect(result.category).toBe(GoalCategory.POWER);
    });

    it('parses JSON wrapped in markdown fences (Claude does this)', async () => {
      gateway.chat.mockResolvedValue({
        text: '```json\n{"title": "Read 12 books"}\n```',
      });

      const result = await service.propose(USER_SUB, { raw: 'Read more' });

      expect(result.title).toBe('Read 12 books');
    });

    it('falls back to raw text as title when JSON is malformed', async () => {
      gateway.chat.mockResolvedValue({ text: 'not valid json' });

      const result = await service.propose(USER_SUB, { raw: 'Run more' });

      expect(result.title).toBe('Run more');
    });

    it('strips invalid category values', async () => {
      gateway.chat.mockResolvedValue({
        text: JSON.stringify({ title: 'Test', category: 'INVALID' }),
      });

      const result = await service.propose(USER_SUB, { raw: 'Test' });

      expect(result.category).toBeUndefined();
    });

    it.each([
      ['POWER', GoalCategory.POWER],
      [' Knowledge ', GoalCategory.KNOWLEDGE],
      ['SPIRIT', GoalCategory.SPIRITUAL],
      ['spirituality', GoalCategory.SPIRITUAL],
      ['HEALTH', undefined],
    ])('normalises model category %j to %j', async (category, expected) => {
      gateway.chat.mockResolvedValue({
        text: JSON.stringify({ title: 'Test', category }),
      });

      const result = await service.propose(USER_SUB, { raw: 'Test' });

      expect(result.category).toBe(expected);
    });

    it('asks the model for exactly the GoalCategory values', async () => {
      gateway.chat.mockResolvedValue({ text: '{}' });
      await service.propose(USER_SUB, { raw: 'Test' });
      const system = gateway.chat.mock.calls[0][0].messages[0].content;
      expect(system).toContain(
        `category: one of ${Object.values(GoalCategory).join(' | ')}`,
      );
    });

    // A Saturday where the user is, still Friday on the server.
    it("tells the model the user's weekday, and days to use from it", async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-10-02T20:30:00Z'));
      usersService.findByAccountSub.mockResolvedValue({
        id: USER_ID,
        timezone: 'Asia/Karachi',
      });
      gateway.chat.mockResolvedValue({ text: '{}' });
      await service.propose(USER_SUB, { raw: 'Test' });
      jest.useRealTimers();
      const system = gateway.chat.mock.calls[0][0].messages[0].content;
      expect(system).toContain('Today is Saturday, 2026-10-03.');
      expect(system).toContain('1 = Monday');
      expect(system).toContain(
        'once a week [6]; twice a week [2,6]; three times a week [1,3,6]; four times a week [2,4,6,7]',
      );
    });

    // Dec 27 where the user is: "by October" is next year's, "by December" is not.
    it('tells the model when each coming month ends', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2027-12-26T20:30:00Z'));
      usersService.findByAccountSub.mockResolvedValue({
        id: USER_ID,
        timezone: 'Asia/Karachi',
      });
      gateway.chat.mockResolvedValue({ text: '{}' });
      await service.propose(USER_SUB, { raw: 'Test' });
      jest.useRealTimers();
      const system = gateway.chat.mock.calls[0][0].messages[0].content;
      expect(system).toMatch(
        /end on 2027-12-31, 2028-01-31, 2028-02-29, .*, 2028-10-31, 2028-11-30\. /,
      );
    });

    it('takes out a currency the user did not write, and keeps one they did', async () => {
      gateway.chat.mockResolvedValue({
        text: JSON.stringify({
          title: 'Save $10,000',
          costText: '€ 5 a day',
          benefitText: 'US$10,000 put by',
          failureText: '10 000 € short',
        }),
      });
      const draft = (raw: string) => service.propose(USER_SUB, { raw });

      expect(await draft('save ten thousand')).toMatchObject({
        title: 'Save 10,000',
        costText: '5 a day',
        benefitText: '10,000 put by',
        failureText: '10 000 short',
      });
      for (const raw of [
        'save $10000',
        'save 10000 dollars',
        'save 10000usd',
        'save Rs5000',
      ]) {
        expect((await draft(raw)).title).toBe('Save $10,000');
      }
    });

    it('strips a past or malformed deadline', async () => {
      gateway.chat
        .mockResolvedValueOnce({
          text: JSON.stringify({ title: 'Test', deadline: '2023-10-31' }),
        })
        .mockResolvedValueOnce({
          text: JSON.stringify({ title: 'Test', deadline: 'someday' }),
        });

      expect(
        (await service.propose(USER_SUB, { raw: 'Test' })).deadline,
      ).toBeUndefined();
      expect(
        (await service.propose(USER_SUB, { raw: 'Test' })).deadline,
      ).toBeUndefined();
    });

    it('throws NotFoundException when user not found', async () => {
      usersService.findByAccountSub.mockResolvedValue(null);
      await expect(service.propose(USER_SUB, { raw: 'Test' })).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // An unknown id used to reach the foreign key and come back as a 500.
  it('answers 404 for a mentor that does not exist, and saves nothing', async () => {
    repo.manager.existsBy.mockResolvedValue(false);
    repo.findOne.mockResolvedValue(makeGoal());
    await expect(
      service.create(USER_SUB, { title: 'Run', mentorId: 999 }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.update('goal-uuid-1', USER_SUB, { mentorId: 999 }),
    ).rejects.toThrow(NotFoundException);
    expect(repo.manager.transaction).not.toHaveBeenCalled();
  });

  // Outside the column's range the existence check itself raises: a 500 again.
  it('refuses a mentorId the column cannot hold, and takes null for none', async () => {
    const errors = (mentorId: number | null) =>
      validate(plainToInstance(UpdateGoalDto, { mentorId }));
    expect(await errors(2 ** 31)).toHaveLength(1);
    expect(await errors(-(2 ** 31) - 1)).toHaveLength(1);
    expect(await errors(1)).toHaveLength(0);
    expect(await errors(null)).toHaveLength(0);
  });

  describe('create', () => {
    it('resolves sub and creates a goal', async () => {
      const dto = { title: 'Run daily', category: GoalCategory.POWER };
      const goal = makeGoal({ title: 'Run daily' });
      repo.create.mockReturnValue(goal);
      repo.save.mockResolvedValue(goal);

      const result = await service.create(USER_SUB, dto as any);

      expect(usersService.findByAccountSub).toHaveBeenCalledWith(USER_SUB);
      expect(repo.create).toHaveBeenCalledWith({ ...dto, userId: USER_ID });
      expect(result.title).toBe('Run daily');
    });

    it('seeds a first task due today from the goal repeatRule', async () => {
      const goal = makeGoal({
        title: 'Run daily',
        repeatRule: { frequency: 'weekly' },
      });
      repo.create.mockReturnValue(goal);
      repo.save.mockResolvedValue(goal);

      await service.create(USER_SUB, { title: 'Run daily' } as any);

      expect(taskRepo.save).toHaveBeenCalledTimes(1);
      const task = taskRepo.create.mock.calls[0][0];
      expect(task).toMatchObject({
        goalId: goal.id,
        title: 'Run daily',
        repeatFrequency: TaskRepeatFrequency.WEEKLY,
      });
      // The user's today (UTC when unset), at their midnight.
      expect(task.dueOn).toBe(localDay('UTC'));
      expect(task.dueDate).toEqual(new Date(`${task.dueOn}T00:00:00Z`));
    });

    // 20:30 UTC Oct 17 is already Oct 18 in Karachi: the first task belongs
    // to the user's today, not the server's.
    it("seeds the first task on the user's local today", async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-10-17T20:30:00Z'));
      usersService.findByAccountSub.mockResolvedValue({
        id: USER_ID,
        timezone: 'Asia/Karachi',
      });
      const goal = makeGoal({ repeatRule: { frequency: 'daily' } });
      repo.create.mockReturnValue(goal);
      repo.save.mockResolvedValue(goal);

      await service.create(USER_SUB, { title: 'Run daily' } as any);
      jest.useRealTimers();

      const task = taskRepo.create.mock.calls[0][0];
      expect(task.dueOn).toBe('2026-10-18');
      expect(task.dueDate).toEqual(new Date('2026-10-17T19:00:00Z'));
    });

    // "Twice a week" was saved with its days and came back once a week, on the
    // weekday it was signed. Oct 3 2026 is a Saturday.
    it.each([
      [[2, 4], '2026-10-06', [2, 4]],
      [[2, 6], '2026-10-03', [2, 6]],
      [[0, 3], '2026-10-03', undefined],
    ])(
      'seeds a weekly goal on %j first on %s',
      async (days, dueOn, repeatDays) => {
        jest.useFakeTimers().setSystemTime(new Date('2026-10-03T12:00:00Z'));
        const goal = makeGoal({ repeatRule: { frequency: 'weekly', days } });
        repo.create.mockReturnValue(goal);
        repo.save.mockResolvedValue(goal);

        await service.create(USER_SUB, { title: 'Swim' } as any);
        jest.useRealTimers();

        const task = taskRepo.create.mock.calls[0][0];
        expect(task).toMatchObject({ repeatFrequency: 'weekly', dueOn });
        expect(task.repeatDays).toEqual(repeatDays);
      },
    );

    // The app has no way to add a task, so a goal seeded with none was a dead
    // end (every hand-filled wizard goal, Oct 17 simulator QA).
    it('seeds a single one-off task when the goal has no recognisable repeatRule', async () => {
      const goal = makeGoal({ title: 'One-off', repeatRule: undefined });
      repo.create.mockReturnValue(goal);
      repo.save.mockResolvedValue(goal);

      await service.create(USER_SUB, { title: 'One-off' } as any);

      expect(taskRepo.save).toHaveBeenCalledTimes(1);
      expect(taskRepo.create.mock.calls[0][0]).toMatchObject({
        goalId: goal.id,
        title: 'One-off',
        repeatFrequency: TaskRepeatFrequency.NONE,
      });
    });

    it('throws NotFoundException when user not found', async () => {
      usersService.findByAccountSub.mockResolvedValue(null);
      await expect(
        service.create(USER_SUB, { title: 'x' } as any),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // A signing that timed out may have been saved: signed again with the same
  // id, it is the same goal.
  describe('create with an id from the app', () => {
    const ID = '5f0c1d9e-8a4b-4c6d-9e2f-1a2b3c4d5e6f';
    const dto: CreateGoalDto = {
      id: ID,
      title: 'Swim',
      deadline: '2027-06-14',
      repeatRule: { frequency: 'weekly', days: [2, 4] },
    };
    // As the row comes back: null for what was left out.
    const stored = () =>
      makeGoal({
        id: ID,
        title: 'Swim',
        description: null as unknown as undefined,
        deadline: new Date('2027-06-14'),
        repeatRule: { days: [2, 4], frequency: 'weekly' },
      });
    const first = {
      id: 'task-1',
      title: 'Swim',
      status: TaskStatus.PENDING,
      repeatFrequency: TaskRepeatFrequency.WEEKLY,
      repeatDays: [2, 4],
    };

    beforeEach(() => {
      // Oct 3 2026 is a Saturday.
      jest.useFakeTimers().setSystemTime(new Date('2026-10-03T12:00:00Z'));
      repo.create.mockImplementation((x) => x);
      repo.findOne.mockResolvedValue(stored());
      taskRepo.find.mockResolvedValue([first]);
      insertGoal.mockResolvedValue([]); // already there
    });
    afterEach(() => jest.useRealTimers());

    it('inserts a new one, never saves over a row, and seeds its task', async () => {
      insertGoal.mockResolvedValue([{ id: ID }]);
      const result = await service.create(USER_SUB, dto);
      expect(insertGoal).toHaveBeenCalledWith({ ...dto, userId: USER_ID });
      expect(orIgnore).toHaveBeenCalled(); // or a second one is a 500
      expect(repo.save).not.toHaveBeenCalled();
      expect(taskRepo.save).toHaveBeenCalledTimes(1);
      expect(taskRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ goalId: ID, dueOn: '2026-10-06' }),
      );
      expect(result.id).toBe(ID);
    });

    it('gives back the goal and changes nothing when the same is signed again', async () => {
      const result = await service.create(USER_SUB, dto);
      expect(result).toMatchObject({ id: ID, title: 'Swim' });
      for (const write of [repo.save, taskRepo.save, taskRepo.update])
        expect(write).not.toHaveBeenCalled();
    });

    it('replaces what was signed, and the first task with it', async () => {
      const goal = { ...stored(), pushLevel: 2, status: GoalStatus.PAUSED };
      repo.findOne.mockResolvedValue(goal);
      await service.create(USER_SUB, {
        id: ID,
        title: 'Read',
        repeatRule: { frequency: 'daily' },
      });
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: ID,
          title: 'Read',
          deadline: null, // left out this time
          pushLevel: 2,
          status: GoalStatus.PAUSED,
          createdAt: goal.createdAt,
        }),
      );
      expect(taskRepo.save).not.toHaveBeenCalled();
      expect(taskRepo.update).toHaveBeenCalledWith(
        { id: 'task-1' },
        expect.objectContaining({
          title: 'Read',
          repeatFrequency: TaskRepeatFrequency.DAILY,
          repeatDays: null,
          dueOn: '2026-10-03',
        }),
      );
      expect(query.mock.calls[0][0]).toContain('pg_advisory_xact_lock');
    });

    // The column is null where the goal's own rule has no days at all.
    it('replaces the first task of a plain daily one', async () => {
      const daily = { frequency: 'daily' };
      repo.findOne.mockResolvedValue({ ...stored(), repeatRule: daily });
      taskRepo.find.mockResolvedValue([
        {
          ...first,
          repeatFrequency: TaskRepeatFrequency.DAILY,
          repeatDays: null,
        },
      ]);
      await service.create(USER_SUB, {
        ...dto,
        title: 'Read',
        repeatRule: daily,
      });
      expect(taskRepo.update).toHaveBeenCalledWith(
        { id: 'task-1' },
        expect.objectContaining({ title: 'Read' }),
      );
    });

    it('gives it a task again when they deleted the only one', async () => {
      taskRepo.find.mockResolvedValue([]);
      await service.create(USER_SUB, { ...dto, title: 'Read' });
      expect(taskRepo.update).not.toHaveBeenCalled();
      expect(taskRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Read', goalId: ID }),
      );
    });

    it('takes the days the hourly job added meanwhile with it', async () => {
      const next = { ...first, id: 'task-2', parentTaskId: 'task-1' };
      taskRepo.find.mockResolvedValue([next, first]);
      await service.create(USER_SUB, { ...dto, title: 'Read' });
      expect(taskRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({ order: { occurrenceIndex: 'DESC' } }),
      );
      expect(taskRepo.remove).toHaveBeenCalledWith([next]);
      expect(taskRepo.update).toHaveBeenLastCalledWith(
        { id: 'task-1' },
        expect.objectContaining({ title: 'Read' }),
      );
    });

    // Tuesday's was deleted, then Thursday's: each is kept on the row after it.
    it('keeps the days they deleted meanwhile deleted', async () => {
      const deleted = ['2026-10-06', '2026-10-08'];
      taskRepo.find.mockResolvedValue([
        {
          ...first,
          id: 'task-2',
          parentTaskId: 'task-1',
          deletedDays: [deleted[1]],
        },
        { ...first, deletedDays: [deleted[0]] },
      ]);
      await service.create(USER_SUB, { ...dto, title: 'Read' });
      expect(taskRepo.update).toHaveBeenLastCalledWith(
        { id: 'task-1' },
        expect.objectContaining({ dueOn: '2026-10-13', deletedDays: deleted }),
      );
    });

    it.each([
      ['given a name of its own', [{ ...first, title: 'Buy goggles' }]],
      ['given a detail', [{ ...first, description: 'At the lake' }]],
      [
        'given another rhythm',
        [{ ...first, repeatFrequency: TaskRepeatFrequency.MONTHLY }],
      ],
      ['given other days', [{ ...first, repeatDays: [2] }]],
      ['answered', [{ ...first, status: TaskStatus.COMPLETED }]],
      ['no longer the only one', [first, { ...first, id: 'task-2' }]],
      [
        'followed by an answered one',
        [
          {
            ...first,
            id: 'task-2',
            parentTaskId: 'task-1',
            status: TaskStatus.COMPLETED,
          },
          first,
        ],
      ],
    ])('leaves the first task alone once it is %s', async (_, tasks) => {
      taskRepo.find.mockResolvedValue(tasks);
      await service.create(USER_SUB, { ...dto, title: 'Read' });
      expect(repo.save).toHaveBeenCalledTimes(1);
      expect(taskRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
      );
      for (const write of [taskRepo.save, taskRepo.update, taskRepo.remove])
        expect(write).not.toHaveBeenCalled();
    });

    it("answers 409 for someone else's, and changes nothing", async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.create(USER_SUB, dto)).rejects.toThrow(
        ConflictException,
      );
      expect(repo.findOne).toHaveBeenCalledWith(
        // A full lock deadlocks with a miss being saved: it adds a task.
        expect.objectContaining({
          where: { id: ID, userId: USER_ID },
          lock: { mode: 'for_no_key_update' },
        }),
      );
      expect(repo.save).not.toHaveBeenCalled();
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    it('takes a uuid or nothing, and never one on edit', async () => {
      const errors = (id: unknown) =>
        validate(plainToInstance(CreateGoalDto, { title: 'Swim', id }));
      expect(await errors(ID)).toHaveLength(0);
      expect(await errors(undefined)).toHaveLength(0);
      expect(await errors(null)).toHaveLength(1);
      expect(await errors('1')).toHaveLength(1);
      expect(
        await validate(
          plainToInstance(UpdateGoalDto, { id: ID }),
          GLOBAL_VALIDATION_PIPE_OPTIONS,
        ),
      ).toHaveLength(1);
    });
  });

  describe('findAllForUser', () => {
    it('returns goals for the resolved user', async () => {
      repo.find.mockResolvedValue([makeGoal(), makeGoal({ id: 'b' })]);

      const result = await service.findAllForUser(USER_SUB);

      expect(repo.find).toHaveBeenCalledWith({
        where: { userId: USER_ID },
        order: { createdAt: 'DESC' },
        take: 100,
      });
      expect(result).toHaveLength(2);
    });

    it('rejects a limit outside 1..200', async () => {
      await expect(service.findAllForUser(USER_SUB, '500')).rejects.toThrow(
        'limit must be an integer from 1 to 200',
      );
    });
  });

  describe('findOne', () => {
    it('returns goal when owned by user', async () => {
      repo.findOne.mockResolvedValue(makeGoal());
      const result = await service.findOne('goal-uuid-1', USER_SUB);
      expect(result.id).toBe('goal-uuid-1');
    });

    it('throws NotFoundException when goal not found', async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.findOne('missing', USER_SUB)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws ForbiddenException when user does not own goal', async () => {
      repo.findOne.mockResolvedValue(makeGoal({ userId: 99 }));
      await expect(service.findOne('goal-uuid-1', USER_SUB)).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  // "Today" is the user's, not the server's: UTC is still on Oct 17 at 02:00 in
  // Karachi, and already on Oct 18 at 17:00 in Los Angeles.
  describe("propose on the user's day", () => {
    afterEach(() => jest.useRealTimers());

    it.each([
      ['Asia/Karachi', '2026-10-17T21:00:00Z', '2026-10-18', '2026-10-17'],
      [
        'America/Los_Angeles',
        '2026-10-18T00:00:00Z',
        '2026-10-17',
        '2026-10-16',
      ],
    ])('%s', async (timezone, now, today, yesterday) => {
      jest.useFakeTimers().setSystemTime(new Date(now));
      usersService.findByAccountSub.mockResolvedValue({
        id: USER_ID,
        timezone,
      });
      const deadlineFor = async (deadline: string) => {
        gateway.chat.mockResolvedValue({
          text: JSON.stringify({ title: 'Run', deadline }),
        });
        return (await service.propose(USER_SUB, { raw: 'run' })).deadline;
      };

      expect(await deadlineFor(today)).toBe(today);
      expect(await deadlineFor(yesterday)).toBeUndefined();
      expect(gateway.chat.mock.calls[0][0].messages[0].content).toContain(
        `, ${today}.`,
      );
    });
  });

  describe('update', () => {
    it('merges and saves updated goal', async () => {
      const goal = makeGoal();
      const updated = makeGoal({ title: 'Updated' });
      repo.findOne.mockResolvedValue(goal);
      repo.merge.mockImplementation((g, dto) => Object.assign(g, dto));
      repo.save.mockResolvedValue(updated);

      const result = await service.update('goal-uuid-1', USER_SUB, {
        title: 'Updated',
      });
      expect(result.title).toBe('Updated');
    });

    it('throws ForbiddenException when user does not own goal', async () => {
      repo.findOne.mockResolvedValue(makeGoal({ userId: 99 }));
      await expect(
        service.update('goal-uuid-1', USER_SUB, { title: 'X' }),
      ).rejects.toThrow(ForbiddenException);
    });

    describe('goal edit', () => {
      const edit = async (from: Partial<Goal>, dto: UpdateGoalDto) => {
        repo.findOne.mockResolvedValue(makeGoal({ pushLevel: 0, ...from }));
        repo.merge.mockImplementation((g, d) => Object.assign(g, d));
        repo.save.mockImplementation((g) => g);
        await service.update('goal-uuid-1', USER_SUB, dto);
        return repo.save.mock.calls[0][0] as Goal;
      };

      it('stores an emptied text and a removed deadline as null, not blank', async () => {
        const saved = await edit(
          {
            costText: 'sore legs',
            benefitText: 'energy',
            deadline: new Date('2027-06-14'),
          },
          { costText: ' ', failureText: '', deadline: null },
        );
        expect(saved).toMatchObject({
          costText: null,
          failureText: null,
          deadline: null,
          benefitText: 'energy', // not sent, not touched
        });
      });

      it('raises the push level one step at a time, and lowers it to any', async () => {
        const level = async (from: number, to: number) => {
          repo.save.mockClear();
          return (await edit({ pushLevel: from }, { pushLevel: to })).pushLevel;
        };
        expect(await level(1, 2)).toBe(2);
        expect(await level(2, 2)).toBe(2); // sent twice, raised once
        expect(await level(3, 0)).toBe(0);
        await expect(level(0, 2)).rejects.toThrow(BadRequestException);
        expect(repo.save).not.toHaveBeenCalled();
      });

      it.each([
        [{ deadline: null }, 0],
        [{ deadline: 'someday' }, 1],
        [{ stakeAmount: null }, 0],
        [{ stakeAmount: '50' }, 1],
        [{ stakeAmount: 99_999_999.99 }, 0],
        [{ stakeAmount: 100_000_000 }, 1],
        [{ stakeAmount: -1 }, 1],
        [{ costText: 'x'.repeat(1001) }, 1],
        [{ pushLevel: 0 }, 0],
        [{ pushLevel: null }, 1],
        [{ pushLevel: -1 }, 1],
        [{ pushLevel: 0.5 }, 1],
        [{ pushLevel: 3 }, 0],
        [{ pushLevel: 4 }, 1],
      ])('validates %j with %i error(s)', async (body, errors) => {
        expect(
          await validate(plainToInstance(UpdateGoalDto, body)),
        ).toHaveLength(errors);
      });

      // The update DTO redeclares the stake, so each has its own bounds.
      it('refuses a stake the column cannot hold on create too', async () => {
        const errors = (stakeAmount: number) =>
          validate(
            plainToInstance(CreateGoalDto, { title: 'Run', stakeAmount }),
          );
        expect(await errors(99_999_999.99)).toHaveLength(0);
        expect(await errors(100_000_000)).toHaveLength(1);
        expect(await errors(-1)).toHaveLength(1);
      });
    });

    describe('pause / let it go / resume', () => {
      const TODAY = '2026-10-19';
      const task = (o: Record<string, unknown>) => ({
        goalId: 'goal-uuid-1',
        title: 'Run',
        status: TaskStatus.PENDING,
        repeatFrequency: TaskRepeatFrequency.DAILY,
        ...o,
      });
      const resume = async (from: GoalStatus) => {
        repo.findOne.mockResolvedValue(makeGoal({ status: from }));
        repo.merge.mockImplementation((g, dto) => Object.assign(g, dto));
        repo.save.mockImplementation((g) => g);
        return service.update('goal-uuid-1', USER_SUB, {
          status: GoalStatus.ACTIVE,
        });
      };
      beforeEach(() =>
        jest.useFakeTimers().setSystemTime(new Date(`${TODAY}T09:00:00Z`)),
      );
      afterEach(() => jest.useRealTimers());

      it.each([GoalStatus.PAUSED, GoalStatus.ARCHIVED])(
        'sets %s without touching tasks',
        async (status) => {
          repo.findOne.mockResolvedValue(makeGoal());
          repo.merge.mockImplementation((g, dto) => Object.assign(g, dto));
          repo.save.mockImplementation((g) => g);

          const result = await service.update('goal-uuid-1', USER_SUB, {
            status,
          });

          expect(result.status).toBe(status);
          expect(taskRepo.find).not.toHaveBeenCalled();
        },
      );

      it('brings the newest stranded task to today and drops the older ones', async () => {
        const newest = task({
          id: 'b',
          parentTaskId: 'a',
          occurrenceIndex: 5,
          dueOn: '2026-10-10',
        });
        const older = task({
          id: 'a',
          occurrenceIndex: 4,
          dueOn: '2026-10-09',
        });
        taskRepo.find.mockResolvedValue([newest, older]);

        const result = await resume(GoalStatus.PAUSED);

        expect(result.status).toBe(GoalStatus.ACTIVE);
        expect(taskRepo.save).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'b', dueOn: TODAY }),
        );
        expect(taskRepo.remove).toHaveBeenCalledWith([older]);
      });

      it('locks the tasks it reads, so an answer landing meanwhile survives', async () => {
        taskRepo.find.mockResolvedValue([]);
        await resume(GoalStatus.PAUSED);
        expect(taskRepo.find).toHaveBeenCalledWith(
          expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
        );
      });

      it('leaves a goal that already has work today alone, minus stale rows', async () => {
        const stale = task({
          id: 'a',
          occurrenceIndex: 4,
          dueOn: '2026-10-18',
        });
        const todays = task({
          id: 'b',
          parentTaskId: 'a',
          occurrenceIndex: 5,
          dueOn: TODAY,
        });
        taskRepo.find.mockResolvedValue([todays, stale]);

        await resume(GoalStatus.PAUSED);

        expect(taskRepo.save).not.toHaveBeenCalled();
        expect(taskRepo.remove).toHaveBeenCalledWith([stale]);
      });

      it('gives a repeating goal with nothing pending its next occurrence today', async () => {
        taskRepo.find.mockResolvedValue([
          task({
            id: 'done',
            occurrenceIndex: 3,
            status: TaskStatus.COMPLETED,
            dueOn: '2026-10-01',
          }),
        ]);

        await resume(GoalStatus.ARCHIVED);

        expect(taskRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            parentTaskId: 'done',
            occurrenceIndex: 4,
            dueOn: TODAY,
          }),
        );
      });

      it('does not invent work for a finished one-off goal', async () => {
        taskRepo.find.mockResolvedValue([
          task({
            id: 'done',
            status: TaskStatus.COMPLETED,
            repeatFrequency: TaskRepeatFrequency.NONE,
            dueOn: '2026-10-01',
          }),
        ]);

        await resume(GoalStatus.PAUSED);

        expect(taskRepo.save).not.toHaveBeenCalled();
      });
    });
  });

  describe('remove', () => {
    it('removes goal owned by user', async () => {
      const goal = makeGoal();
      repo.findOne.mockResolvedValue(goal);
      repo.remove.mockResolvedValue(undefined);

      await expect(
        service.remove('goal-uuid-1', USER_SUB),
      ).resolves.toBeUndefined();
      expect(repo.remove).toHaveBeenCalledWith(goal);
    });

    it('throws ForbiddenException when user does not own goal', async () => {
      repo.findOne.mockResolvedValue(makeGoal({ userId: 99 }));
      await expect(service.remove('goal-uuid-1', USER_SUB)).rejects.toThrow(
        ForbiddenException,
      );
    });
  });
});

describe('toProposal', () => {
  it('replaces a wrong-shaped model reply with the fallback title', () => {
    expect(toProposal({ title: 42 }, 'run a 5k')).toMatchObject({
      title: 'run a 5k',
    });
    expect(toProposal([], 'run a 5k').title).toBe('run a 5k');
    expect(toProposal(null, 'run a 5k').title).toBe('run a 5k');
  });

  it('drops non-string fields and non-object repeat rules', () => {
    const p = toProposal(
      { title: 'Run', costText: 5, repeatRule: ['daily'] },
      'x',
    );
    expect(p.costText).toBeUndefined();
    expect(p.repeatRule).toBeUndefined();
  });

  it.each([
    [
      { frequency: 'weekly', days: [4, 2] },
      { frequency: 'weekly', days: [2, 4] },
    ],
    [
      { frequency: 'Weekly', days: [2, 2] },
      { frequency: 'weekly', days: [2] },
    ],
    // Counted from Sunday = 0: which days it means is a guess.
    [{ frequency: 'weekly', days: [0, 3] }, { frequency: 'weekly' }],
    [{ frequency: 'weekly', days: [8] }, { frequency: 'weekly' }],
    [{ frequency: 'weekly', days: ['Tuesday'] }, { frequency: 'weekly' }],
    [{ frequency: 'weekly', days: 2 }, { frequency: 'weekly' }],
    [
      { frequency: 'weekly', days: [1, 2, 3, 4, 5, 6, 7] },
      { frequency: 'daily' },
    ],
    [{ frequency: 'daily', days: [1] }, { frequency: 'daily' }],
    [{ frequency: 'monthly' }, { frequency: 'monthly' }],
    [{ frequency: 'none' }, undefined],
    [{ frequency: 'sometimes' }, undefined],
    [{ frequency: { toString: 0 } }, undefined], // String() throws on this
    [{}, undefined],
  ])('reads the repeat rule %j as %j', (repeatRule, expected) => {
    expect(toProposal({ title: 'Swim', repeatRule }, 'x').repeatRule).toEqual(
      expected,
    );
  });

  it('caps text at the CreateGoalDto limits', () => {
    const p = toProposal({ title: 'Run', failureText: 'a'.repeat(5000) }, 'x');
    expect(p.failureText).toHaveLength(1000);
  });
});
