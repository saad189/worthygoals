import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Goal, Task, TaskCompletion } from 'src/database/models';
import { DashboardService } from '../dashboard.service';
import { UsersService } from '../../users/users.service';
import { addDays, localDay } from 'src/common/timezone';

const USER_ID = 1;
const USER_SUB = 'cognito-sub-abc';

describe('DashboardService', () => {
  let service: DashboardService;
  let goalRepo: { find: jest.Mock; manager: { query: jest.Mock } };
  let taskRepo: { createQueryBuilder: jest.Mock };
  let completionRepo: { createQueryBuilder: jest.Mock };
  let usersService: { findByAccountSub: jest.Mock };

  const makeQb = (results: unknown[]) => ({
    innerJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    groupBy: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(results),
    getRawMany: jest.fn().mockResolvedValue(results),
  });

  beforeEach(async () => {
    goalRepo = {
      find: jest.fn(),
      manager: { query: jest.fn().mockResolvedValue([]) },
    };
    taskRepo = { createQueryBuilder: jest.fn().mockReturnValue(makeQb([])) };
    completionRepo = {
      createQueryBuilder: jest.fn().mockReturnValue(makeQb([])),
    };
    usersService = {
      findByAccountSub: jest.fn().mockResolvedValue({ id: USER_ID }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DashboardService,
        { provide: getRepositoryToken(Goal), useValue: goalRepo },
        { provide: getRepositoryToken(Task), useValue: taskRepo },
        {
          provide: getRepositoryToken(TaskCompletion),
          useValue: completionRepo,
        },
        { provide: UsersService, useValue: usersService },
      ],
    }).compile();

    service = module.get<DashboardService>(DashboardService);
  });

  it('throws NotFoundException when user not found', async () => {
    usersService.findByAccountSub.mockResolvedValue(null);
    goalRepo.find = jest.fn().mockResolvedValue([]);
    await expect(service.getDashboard(USER_SUB)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('returns empty dashboard when user has no goals', async () => {
    goalRepo.find = jest.fn().mockResolvedValue([]);
    const result = await service.getDashboard(USER_SUB);
    expect(result.goals).toHaveLength(0);
    expect(result.todayProgress).toEqual({ completed: 0, total: 0 });
    expect(result.weekCompletions).toHaveLength(7);
  });

  it('builds goal summaries from SQL day rows and today counts, not hydrated entities', async () => {
    goalRepo.find.mockResolvedValue([
      { id: 'g1', title: 'Run', category: 'power' },
    ]);
    // Day rows are what Postgres returns: days in the user's zone. Building
    // them from the machine's local date failed whenever that date differed
    // from the user's (here UTC — the mock user has no timezone).
    const today = localDay(undefined);
    const day = (offset: number) => addDays(today, -offset);
    goalRepo.manager.query.mockResolvedValue([
      { goalId: 'g1', day: day(0) },
      { goalId: 'g1', day: day(1) },
      { goalId: 'g1', day: day(2) },
    ]);
    taskRepo.createQueryBuilder
      .mockReturnValueOnce(makeQb([])) // today's pending tasks
      .mockReturnValueOnce(
        makeQb([{ goalId: 'g1', total: '2', completed: '1' }]),
      ); // today's per-goal counts

    const result = await service.getDashboard(USER_SUB);

    expect(goalRepo.find.mock.calls[0][0].relations).toBeUndefined();
    expect(result.goals[0]).toMatchObject({
      currentStreak: 3,
      longestStreak: 3,
      todayTaskCount: 2,
      completedTodayCount: 1,
    });
    expect(result.todayProgress).toEqual({ completed: 1, total: 2 });
  });

  it("lists the repeating tasks left open on the user's yesterday, outside today's counts", async () => {
    // 19:30 UTC on Dec 19 = 00:30 on Dec 20 in Karachi.
    jest.useFakeTimers({ now: new Date('2026-12-19T19:30:00Z') });
    usersService.findByAccountSub.mockResolvedValue({
      id: USER_ID,
      timezone: 'Asia/Karachi',
    });
    goalRepo.find.mockResolvedValue([{ id: 'g1', title: 'Run' }]);
    const yesterday = makeQb([
      { id: 't0', title: 'Run', goalId: 'g1', status: 'pending' },
    ]);
    taskRepo.createQueryBuilder
      .mockReturnValueOnce(makeQb([]))
      .mockReturnValueOnce(makeQb([]))
      .mockReturnValueOnce(yesterday);

    const result = await service.getDashboard(USER_SUB);
    jest.useRealTimers();

    expect(result.yesterdaysTasks).toEqual([
      expect.objectContaining({ id: 't0', goalId: 'g1' }),
    ]);
    const params = Object.assign(
      {},
      ...yesterday.andWhere.mock.calls.map(([, p]) => p),
    );
    expect(params).toEqual({
      active: 'active',
      day: '2026-12-19',
      status: 'pending',
      once: 'none', // one-offs are carried over to today instead
    });
    expect(result.todaysTasks).toEqual([]);
    expect(result.todayProgress).toEqual({ completed: 0, total: 0 });
  });

  // The streak is judged on the user's calendar day, whatever the server's
  // zone and whatever the UTC date is at that moment.
  describe('streak at the user’s midnight', () => {
    const streakAt = async (now: string, timezone: string, days: string[]) => {
      jest.useFakeTimers({ now: new Date(now) });
      usersService.findByAccountSub.mockResolvedValue({
        id: USER_ID,
        timezone,
      });
      goalRepo.find.mockResolvedValue([{ id: 'g1', title: 'Run' }]);
      goalRepo.manager.query.mockResolvedValue(
        days.map((day) => ({ goalId: 'g1', day })),
      );
      const result = await service.getDashboard(USER_SUB);
      return result.goals[0].currentStreak;
    };

    afterEach(() => jest.useRealTimers());

    it('east of UTC: 00:30 in Karachi is already the next day there', async () => {
      // 19:30 UTC on Dec 19 = 00:30 PKT on Dec 20.
      await expect(
        streakAt('2026-12-19T19:30:00Z', 'Asia/Karachi', [
          '2026-12-18',
          '2026-12-19',
          '2026-12-20',
        ]),
      ).resolves.toBe(3);
    });

    it('west of UTC: 20:00 in Los Angeles is still the previous day there', async () => {
      // 04:00 UTC on Dec 20 = 20:00 PST on Dec 19; last completion Dec 18.
      await expect(
        streakAt('2026-12-20T04:00:00Z', 'America/Los_Angeles', [
          '2026-12-17',
          '2026-12-18',
        ]),
      ).resolves.toBe(2);
    });
  });

  describe('computeStreak', () => {
    it('returns 0,0 for empty dates', () => {
      expect(service.computeStreak([])).toEqual({ current: 0, longest: 0 });
    });

    it('returns current=1, longest=1 for a single completion today', () => {
      const result = service.computeStreak([new Date()]);
      expect(result.current).toBe(1);
      expect(result.longest).toBe(1);
    });

    it('computes longest streak correctly across a gap', () => {
      const dates = [
        new Date('2026-01-01'),
        new Date('2026-01-02'),
        new Date('2026-01-03'),
        new Date('2026-01-05'), // gap
        new Date('2026-01-06'),
      ];
      const { longest } = service.computeStreak(dates);
      expect(longest).toBe(3);
    });

    it('deduplicates same-day completions before counting', () => {
      // All local: a date-only string parses as UTC midnight, which is the
      // previous local day west of UTC.
      const dates = [
        new Date(2026, 0, 1, 9),
        new Date(2026, 0, 1, 18), // same day
        new Date(2026, 0, 2),
      ];
      const { longest } = service.computeStreak(dates);
      expect(longest).toBe(2);
    });

    // Calendar days back, not 24 h steps: after a DST change, now − 24 h can
    // land two calendar days back.
    const daysAgo = (n: number) => {
      const now = new Date();
      return new Date(now.getFullYear(), now.getMonth(), now.getDate() - n, 12);
    };

    it('current streak is 0 if last completion was 2+ days ago', () => {
      const { current } = service.computeStreak([daysAgo(2)]);
      expect(current).toBe(0);
    });

    it('current streak counts from yesterday when today has no completion', () => {
      const { current } = service.computeStreak([daysAgo(1), daysAgo(2)]);
      expect(current).toBe(2);
    });
  });
});
