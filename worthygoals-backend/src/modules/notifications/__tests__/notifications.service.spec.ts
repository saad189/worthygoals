import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NotificationLog } from 'src/database/models/notification-log.entity';
import { PushToken } from 'src/database/models/push-token.entity';
import {
  NotificationsService,
  isSecondLocalDay,
} from '../notifications.service';
import { NOTIFICATION_QUEUE } from '../types/notification-job.types';

const USER_ID = 1;

describe('NotificationsService', () => {
  let service: NotificationsService;
  let tokenRepo: Record<string, jest.Mock>;
  let logRepo: Record<string, jest.Mock>;
  let queue: { add: jest.Mock; addBulk: jest.Mock };

  beforeEach(async () => {
    tokenRepo = {
      upsert: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue(undefined),
      find: jest.fn().mockResolvedValue([]),
      // activeUserPages: first call returns the page, the next an empty one.
      manager: { query: jest.fn().mockResolvedValue([]) } as any,
    };
    const qb: Record<string, jest.Mock> = {};
    for (const m of ['select', 'where', 'andWhere']) {
      qb[m] = jest.fn(() => qb);
    }
    qb.getRawOne = jest.fn().mockResolvedValue({ n: '0' });
    logRepo = {
      count: jest.fn().mockResolvedValue(0),
      find: jest.fn().mockResolvedValue([]),
      createQueryBuilder: jest.fn(() => qb),
      qb: qb as any,
      save: jest.fn().mockResolvedValue(undefined),
      manager: { query: jest.fn().mockResolvedValue([]) } as any,
    };
    queue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
      addBulk: jest.fn().mockResolvedValue([]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsService,
        { provide: getRepositoryToken(PushToken), useValue: tokenRepo },
        { provide: getRepositoryToken(NotificationLog), useValue: logRepo },
        { provide: getQueueToken(NOTIFICATION_QUEUE), useValue: queue },
      ],
    }).compile();

    service = module.get(NotificationsService);
  });

  describe('registerToken', () => {
    it('upserts the token record', async () => {
      await service.registerToken(USER_ID, {
        token: 'ExponentPushToken[abc]',
        platform: 'expo',
        timezone: 'America/Chicago',
      });
      expect(tokenRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: USER_ID,
          token: 'ExponentPushToken[abc]',
        }),
        ['userId', 'token'],
      );
    });

    it("retires the same device token on another user's account", async () => {
      await service.registerToken(USER_ID, { token: 'ExponentPushToken[abc]' });
      const [where, patch] = tokenRepo.update.mock.calls[0];
      expect(where.token).toBe('ExponentPushToken[abc]');
      expect(where.userId).toBeDefined(); // Not(USER_ID)
      expect(patch).toEqual({ active: false });
    });
  });

  describe('unregisterToken', () => {
    it('marks the token inactive', async () => {
      await service.unregisterToken(USER_ID, 'ExponentPushToken[abc]');
      expect(tokenRepo.update).toHaveBeenCalledWith(
        { userId: USER_ID, token: 'ExponentPushToken[abc]' },
        { active: false },
      );
    });
  });

  describe('checkPacingAllowed', () => {
    it('allows when under daily cap', async () => {
      (logRepo.qb as any).getRawOne.mockResolvedValue({ n: '2' });
      const allowed = await service.checkPacingAllowed(USER_ID, 'UTC');
      expect(allowed).toBe(true);
    });

    it('blocks when at daily cap', async () => {
      (logRepo.qb as any).getRawOne.mockResolvedValue({ n: '3' });
      const allowed = await service.checkPacingAllowed(USER_ID, 'UTC');
      expect(allowed).toBe(false);
    });

    it('counts notifications, not per-token rows', async () => {
      await service.checkPacingAllowed(USER_ID, 'UTC');
      expect((logRepo.qb as any).select).toHaveBeenCalledWith(
        'COUNT(DISTINCT l.kind)',
        'n',
      );
    });
  });

  describe('materializeNext24h', () => {
    const onePage = (
      rows: Array<{ userId: number; timezone: string; checkInHour?: number }>,
    ) =>
      (tokenRepo.manager as any).query.mockResolvedValueOnce(
        rows.map((r) => ({ checkInHour: 20, ...r })),
      );

    it('does nothing when no tokens exist', async () => {
      await service.materializeNext24h();
      expect(queue.addBulk).not.toHaveBeenCalled();
    });

    afterEach(() => jest.useRealTimers());

    it('bulk-schedules morning and evening jobs with stable jobIds', async () => {
      // A Wednesday: no weekly review in the next 25 hours.
      jest.useFakeTimers().setSystemTime(new Date('2026-10-14T03:00:00Z'));
      onePage([{ userId: USER_ID, timezone: 'UTC' }]);
      await service.materializeNext24h();
      expect(queue.addBulk).toHaveBeenCalledTimes(1);
      const jobs: Array<{ name: string; opts: { jobId: string } }> =
        queue.addBulk.mock.calls[0][0];
      expect(jobs.map((j) => j.name).sort()).toEqual([
        'evening_check_in',
        'morning_setup',
      ]);
      for (const j of jobs) {
        expect(j.opts.jobId).toMatch(/^1:(morning_setup|evening_check_in):/);
      }
    });

    it("queues the evening push at each user's own hour", async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-10-14T13:00:00Z'));
      onePage([
        { userId: 1, timezone: 'UTC' },
        { userId: 2, timezone: 'Asia/Karachi', checkInHour: 22 },
      ]);
      await service.materializeNext24h();
      const evenings = queue.addBulk.mock.calls[0][0]
        .filter((j: { name: string }) => j.name === 'evening_check_in')
        .map((j: { data: { scheduledFor: string } }) => j.data.scheduledFor);
      expect(evenings).toEqual([
        '2026-10-14T20:00:00.000Z',
        '2026-10-14T17:00:00.000Z',
      ]);
    });

    // The hourly run at 19:00 is too late for 19:00.
    it('queues one user at once when a change asks for it', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-10-14T18:40:00Z'));
      onePage([{ userId: USER_ID, timezone: 'UTC', checkInHour: 19 }]);
      service.scheduleSoon(USER_ID);
      await jest.advanceTimersByTimeAsync(0);
      const [, params] = (tokenRepo.manager as any).query.mock.calls[0];
      expect(params[2]).toBe(USER_ID);
      expect(queue.addBulk.mock.calls[0][0]).toContainEqual(
        expect.objectContaining({
          name: 'evening_check_in',
          opts: {
            jobId: `1:evening_check_in:${Date.parse('2026-10-14T19:00:00Z')}`,
            delay: 20 * 60 * 1000,
          },
        }),
      );
    });

    it('queues for a phone that registers just before the hour', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-10-14T19:10:00Z'));
      onePage([{ userId: USER_ID, timezone: 'UTC' }]);
      await service.registerToken(USER_ID, { token: 'ExponentPushToken[abc]' });
      await jest.advanceTimersByTimeAsync(0);
      expect(queue.addBulk.mock.calls[0][0]).toContainEqual(
        expect.objectContaining({
          data: expect.objectContaining({
            scheduledFor: '2026-10-14T20:00:00.000Z',
          }),
        }),
      );
    });

    // The weekly review push had copy and a route, but nothing scheduled it.
    it("adds the weekly review at 18:00 on the user's own Sunday", async () => {
      // Sat 20:00 UTC = Sun 01:00 in Karachi: their Sunday 18:00 is 13:00 UTC.
      jest.useFakeTimers().setSystemTime(new Date('2026-10-17T20:00:00Z'));
      onePage([{ userId: USER_ID, timezone: 'Asia/Karachi' }]);
      await service.materializeNext24h();

      const review = queue.addBulk.mock.calls[0][0].find(
        (j: { name: string }) => j.name === 'weekly_review',
      );
      expect(review.data.scheduledFor).toBe('2026-10-18T13:00:00.000Z');
      expect(review.opts.jobId).toBe(
        `1:weekly_review:${Date.parse('2026-10-18T13:00:00Z')}`,
      );
    });

    // BullMQ ignores an id it holds: the job queued before a flight must not
    // block the one for the same calendar day in the new zone.
    it('gives a new zone its own job for the same local day', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-26T21:00:00Z'));
      onePage([{ userId: USER_ID, timezone: 'America/Los_Angeles' }]);
      await service.materializeNext24h();
      onePage([{ userId: USER_ID, timezone: 'Asia/Karachi' }]);
      await service.materializeNext24h();

      const [before, after] = queue.addBulk.mock.calls.map(
        ([jobs]) =>
          jobs.find((j: { name: string }) => j.name === 'morning_setup').opts
            .jobId as string,
      );
      expect(after).not.toBe(before);
    });

    // Paris to Berlin is a new zone name but the same 08:00: one push, not two.
    it('keeps one job when the new zone has the same clock', async () => {
      for (const timezone of ['Europe/Paris', 'Europe/Berlin']) {
        onePage([{ userId: USER_ID, timezone }]);
        await service.materializeNext24h();
      }
      const [paris, berlin] = queue.addBulk.mock.calls.map(([jobs]) =>
        jobs.map((j: { opts: { jobId: string } }) => j.opts.jobId),
      );
      expect(berlin).toEqual(paris);
    });

    // IsTimeZone accepts an offset. BullMQ throws on an id with any number of
    // colons but two, and addBulk would lose the whole page of users.
    it('builds an id BullMQ accepts from an offset zone', async () => {
      onePage([{ userId: USER_ID, timezone: '+05:30' }]);
      await service.materializeNext24h();
      const [jobs] = queue.addBulk.mock.calls[0];
      for (const j of jobs) expect(j.opts.jobId.split(':')).toHaveLength(3);
    });

    it('pages by userId until a short page', async () => {
      const full = Array.from({ length: 500 }, (_, i) => ({
        userId: i + 1,
        timezone: 'UTC',
      }));
      onePage(full);
      onePage([{ userId: 501, timezone: 'UTC' }]);
      await service.materializeNext24h();
      const calls = (tokenRepo.manager as any).query.mock.calls;
      expect(calls).toHaveLength(2);
      expect(calls[1][1][0]).toBe(500);
      expect(queue.addBulk).toHaveBeenCalledTimes(2);
    });
  });

  describe('scheduleLapseReEngagement', () => {
    const daysAgo = (n: number) =>
      new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

    beforeEach(() => {
      (tokenRepo.manager as any).query.mockResolvedValueOnce([
        { userId: USER_ID, timezone: 'UTC' },
      ]);
    });

    it('enqueues a voiced re_engage with daysSince for a user quiet 3+ days', async () => {
      (logRepo.manager as any).query.mockResolvedValueOnce([
        { userId: USER_ID, lastTs: daysAgo(4) },
      ]);
      await service.scheduleLapseReEngagement();
      expect(queue.add).toHaveBeenCalledWith(
        're_engage',
        expect.objectContaining({
          userId: USER_ID,
          kind: 're_engage',
          payload: { daysSince: 4 },
        }),
        expect.objectContaining({
          jobId: expect.stringContaining(':re_engage:'),
        }),
      );
    });

    it('leaves recently-active users alone', async () => {
      (logRepo.manager as any).query.mockResolvedValue([
        { userId: USER_ID, lastTs: daysAgo(1) },
      ]);
      await service.scheduleLapseReEngagement();
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('skips users who were never active', async () => {
      (logRepo.manager as any).query.mockResolvedValue([
        { userId: USER_ID, lastTs: null },
      ]);
      await service.scheduleLapseReEngagement();
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('suppresses a re_engage sent within the last week', async () => {
      (logRepo.manager as any).query
        .mockResolvedValueOnce([{ userId: USER_ID, lastTs: daysAgo(5) }])
        .mockResolvedValueOnce([{ userId: USER_ID }]);
      await service.scheduleLapseReEngagement();
      expect(queue.add).not.toHaveBeenCalled();
    });
  });

  describe('isSlotTime', () => {
    it.each([
      ['on the hour', 'morning_setup', '2026-12-27T08:00:00Z', 'UTC', true],
      ['an hour late', 'morning_setup', '2026-12-27T09:00:00Z', 'UTC', true],
      [
        'a clock tick early',
        'morning_setup',
        '2026-12-27T07:59:59Z',
        'UTC',
        true,
      ],
      ['two hours late', 'morning_setup', '2026-12-27T10:00:00Z', 'UTC', false],
      // Queued in Karachi for 08:00, delivered after a flight to London.
      [
        '03:00 after a flight',
        'morning_setup',
        '2026-12-27T03:00:00Z',
        'Europe/London',
        false,
      ],
      [
        'an hour west',
        'evening_check_in',
        '2026-12-27T19:00:00Z',
        'Europe/London',
        false,
      ],
      [
        'half-hour zone',
        'weekly_review',
        '2026-12-27T12:30:00Z',
        'Asia/Kolkata',
        true,
      ],
      ['re_engage at 11', 're_engage', '2026-12-27T11:10:00Z', 'UTC', true],
    ] as const)('%s', (_, kind, now, tz, expected) => {
      // An evening job is for 20:00 UTC here; the rest go by the clock alone.
      const job = {
        userId: USER_ID,
        kind,
        scheduledFor: '2026-12-27T20:00:00Z',
      };
      const clock = { timezone: tz, checkInHour: 20 };
      expect(service.isSlotTime(job, clock, new Date(now))).toBe(expected);
    });

    // [the job's own hour, the hour now chosen, when it fires, expected], UTC.
    // 2026-12-27 is a Sunday, the 28th a Monday.
    it.each([
      ['their hour', '28T19', 19, '28T19:00', true],
      ['their hour, delivered late', '28T19', 19, '28T20:30', true],
      ['moved an hour earlier', '28T20', 19, '28T20:00', false],
      ['moved an hour later', '28T20', 21, '28T20:00', false],
      ['moved later while the queue lagged', '28T20', 21, '28T21:00', false],
      ['the last hour, delivered late', '28T22', 22, '28T23:30', true],
      ['Sunday, the weekly review has 18:00', '27T18', 18, '27T18:00', false],
      ['Sunday at another hour', '27T19', 19, '27T19:00', true],
      ['18:00 on a weekday', '28T18', 18, '28T18:00', true],
    ] as const)('evening: %s', (_, slot, checkInHour, now, expected) => {
      const at = (s: string) => new Date(`2026-12-${s}Z`);
      const job = {
        userId: USER_ID,
        kind: 'evening_check_in' as const,
        scheduledFor: at(`${slot}:00`).toISOString(),
      };
      expect(
        service.isSlotTime(job, { timezone: 'UTC', checkInHour }, at(now)),
      ).toBe(expected);
    });
  });

  describe('shouldReEngage', () => {
    const daysAgo = (n: number) =>
      new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();
    const ask = (
      lastTs: string | null,
      goals: { total: number; active: number; lastTs: string | null },
      tasks: object = { missed: true },
    ) => {
      (logRepo.manager as any).query.mockResolvedValueOnce(
        lastTs ? [{ userId: USER_ID, lastTs }] : [],
      );
      (tokenRepo.manager as any).query
        .mockReset()
        .mockResolvedValueOnce([goals])
        .mockResolvedValueOnce([tasks]);
      return service.shouldReEngage(USER_ID, 'UTC');
    };

    it.each([
      ['quiet, one goal active', daysAgo(4), 2, 1, daysAgo(20), true],
      ['quiet, never made a goal', daysAgo(4), 0, 0, null, true],
      ['every goal paused or let go', daysAgo(4), 2, 0, daysAgo(20), false],
      ['came back this morning', daysAgo(0.1), 1, 1, daysAgo(20), false],
      ['made or resumed a goal since', daysAgo(4), 1, 1, daysAgo(0.1), false],
    ] as const)('%s', async (_, last, total, active, goalTs, expected) => {
      await expect(ask(last, { total, active, lastTs: goalTs })).resolves.toBe(
        expected,
      );
    });

    it('quiet with no goal: there is no task to ask about', async () => {
      const goals = { total: 0, active: 0, lastTs: null };
      await expect(ask(daysAgo(4), goals, { missed: null })).resolves.toBe(
        true,
      );
    });

    // Tuesdays and Thursdays, both done: by Monday it is four quiet days.
    it.each([
      ['nothing was due since', { missed: false }, false],
      ['a day was missed since', { missed: true }, true],
      // No row is pending: "Your commitments await your return" was not true.
      ['nothing is open', { missed: null }, false],
    ])('quiet, and %s', async (_, tasks, expected) => {
      const goals = { total: 1, active: 1, lastTs: daysAgo(20) };
      await expect(ask(daysAgo(4), goals, tasks)).resolves.toBe(expected);
      // A one-off still open counts once its own day is over.
      expect((tokenRepo.manager as any).query.mock.lastCall[0]).toMatch(
        /WHEN t."repeatFrequency" = 'none'\s+THEN t."carriedOver" OR t."dueOn" < \$2\s/,
      );
    });
  });

  describe('tokensSentToday', () => {
    it.each(['evening_check_in', 'task_due'] as const)(
      'counts either evening push as the evening slot: %s',
      async (kind) => {
        logRepo.find.mockResolvedValue([{ token: 't' }]);
        await service.tokensSentToday(USER_ID, kind, 'UTC');
        expect(logRepo.find.mock.calls.at(-1)[0].where.kind.value).toEqual([
          'evening_check_in',
          'task_due',
        ]);
      },
    );
  });

  describe('recordSent', () => {
    it('saves a notification log entry', async () => {
      await service.recordSent(
        USER_ID,
        'morning_setup',
        'UTC',
        'ExponentPushToken[abc]',
      );
      expect(logRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: USER_ID,
          kind: 'morning_setup',
          token: 'ExponentPushToken[abc]',
          status: 'sent',
        }),
      );
    });
  });

  // PRD D12: day 2 is the user's own calendar day, not UTC's.
  describe('isSecondLocalDay', () => {
    const LA = 'America/Los_Angeles'; // UTC-8 in December
    const TOKYO = 'Asia/Tokyo'; // UTC+9
    const at = (iso: string) => new Date(iso);

    it.each([
      // 23:30 Dec 16 local, 08:00 Dec 17 local — same UTC day, day 2 locally.
      [
        'west, started just before midnight',
        LA,
        '2026-12-17T07:30:00Z',
        '2026-12-17T16:00:00Z',
        true,
      ],
      // 00:30 Dec 17 local — still day 1 at 08:00 that morning.
      [
        'west, started just after midnight',
        LA,
        '2026-12-17T08:30:00Z',
        '2026-12-17T16:00:00Z',
        false,
      ],
      // 23:30 Dec 16 local, 08:00 Dec 17 local — same UTC day, day 2 locally.
      [
        'east, started just before midnight',
        TOKYO,
        '2026-12-16T14:30:00Z',
        '2026-12-16T23:00:00Z',
        true,
      ],
      [
        'east, started just after midnight',
        TOKYO,
        '2026-12-16T15:30:00Z',
        '2026-12-16T23:00:00Z',
        false,
      ],
      [
        'day three',
        'UTC',
        '2026-12-15T12:00:00Z',
        '2026-12-17T08:00:00Z',
        false,
      ],
    ] as const)('%s', (_, tz, first, now, expected) => {
      expect(isSecondLocalDay(at(first), tz, at(now))).toBe(expected);
    });
  });

  describe('sessionOneRecap', () => {
    const query = () =>
      (tokenRepo.manager as unknown as { query: jest.Mock }).query;
    const NOW = new Date('2026-12-17T16:00:00Z'); // 08:00 Dec 17 in LA
    const goal = (createdAt: string) => ({
      id: 'goal-1',
      title: 'Run a half marathon',
      benefitText: 'To keep up with my kids',
      failureText: null,
      createdAt: new Date(createdAt),
    });

    it('returns the first goal and first reflection on day 2', async () => {
      query()
        .mockResolvedValueOnce([goal('2026-12-17T07:30:00Z')])
        .mockResolvedValueOnce([{ reflection: 'Legs burned' }]);

      const recap = await service.sessionOneRecap(
        USER_ID,
        'America/Los_Angeles',
        NOW,
      );

      expect(recap).toEqual({
        goalTitle: 'Run a half marathon',
        benefit: 'To keep up with my kids',
        failure: undefined,
        reflection: 'Legs burned',
      });
      // Reflections from before today's local midnight only: session one.
      const [, params] = query().mock.calls[1];
      expect(params).toEqual(['goal-1', new Date('2026-12-17T08:00:00Z')]);
      // Only a goal still pursued, and only one from when they signed up.
      const [goalSql] = query().mock.calls[0];
      expect(goalSql).toContain("g.status = 'active'");
      expect(goalSql).toContain('u."dateAdded" + make_interval');
      // Nor one already finished: "The garage awaits".
      expect(goalSql).toContain("t.status = 'pending'");
      expect(goalSql).toContain('c."parentTaskId" = t.id::text');
      expect(query().mock.calls[0][1][2]).toBe('2026-12-17');
    });

    it('returns the goal alone when there is no reflection', async () => {
      query()
        .mockResolvedValueOnce([goal('2026-12-17T07:30:00Z')])
        .mockResolvedValueOnce([]);

      const recap = await service.sessionOneRecap(
        USER_ID,
        'America/Los_Angeles',
        NOW,
      );
      expect(recap?.reflection).toBeUndefined();
    });

    it('is null off day 2, and with no goal at all', async () => {
      query().mockResolvedValueOnce([goal('2026-12-17T08:30:00Z')]);
      await expect(
        service.sessionOneRecap(USER_ID, 'America/Los_Angeles', NOW),
      ).resolves.toBeNull();

      query().mockResolvedValueOnce([]);
      await expect(
        service.sessionOneRecap(USER_ID, 'America/Los_Angeles', NOW),
      ).resolves.toBeNull();
      expect(query()).toHaveBeenCalledTimes(2);
    });
  });
});
