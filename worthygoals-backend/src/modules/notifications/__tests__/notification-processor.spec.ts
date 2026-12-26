/**
 * Guards C2 and C3 — two of the three stacked silent failures on the push path.
 *
 * C2: the processor returned silently when a user had no tokens, at no log
 * level, so the queue drained green while sending nothing. That is why C1
 * (token registration writing a Cognito UUID into an integer column, leaving
 * push_tokens empty) went unnoticed for two months.
 *
 * C3: voicing looked up user_personalities, whose only writer has zero callers
 * in the monorepo. The table is empty, so the lookup always returned null and
 * every push shipped generic fallback copy. users.personalityId is the column
 * the app actually writes.
 */
const mockSend = jest.fn();
const mockReceipts = jest.fn();

// expo-server-sdk ships ESM, which ts-jest's CommonJS transform cannot load.
jest.mock('expo-server-sdk', () => {
  class MockExpo {
    static isExpoPushToken = (t: string) =>
      typeof t === 'string' && t.startsWith('ExponentPushToken');
    chunkPushNotifications = (messages: unknown[]) =>
      messages.length ? [messages] : [];
    sendPushNotificationsAsync = mockSend;
    chunkPushNotificationReceiptIds = (ids: string[]) => [ids];
    getPushNotificationReceiptsAsync = mockReceipts;
  }
  return { __esModule: true, default: MockExpo };
});

import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { Job } from 'bullmq';

import { UsersService } from 'src/modules/users/users.service';
import { NotificationProcessor } from '../notification-processor';
import { NotificationVoicingService } from '../notification-voicing.service';
import { NotificationsService } from '../notifications.service';
import {
  NOTIFICATION_QUEUE,
  PUSH_RECEIPTS_JOB,
} from '../types/notification-job.types';

const USER_ID = 7;

const job = (overrides = {}) =>
  ({
    name: 'morning_setup',
    data: {
      userId: USER_ID,
      kind: 'morning_setup',
      scheduledFor: '2026-09-14T06:00:00Z',
      ...overrides,
    },
  }) as Job<any>;

const clock = (timezone: string) => ({ timezone, checkInHour: 20 });

describe('NotificationProcessor', () => {
  let processor: NotificationProcessor;

  const notifService = {
    getTokens: jest.fn(),
    userClock: jest.fn(),
    isSlotTime: jest.fn(),
    shouldReEngage: jest.fn(),
    todayWork: jest.fn(),
    checkPacingAllowed: jest.fn().mockResolvedValue(true),
    tokensSentToday: jest.fn().mockResolvedValue(new Set()),
    recordSent: jest.fn(),
    deactivateToken: jest.fn(),
    sessionOneRecap: jest.fn().mockResolvedValue(null),
  };
  const queue = { add: jest.fn() };
  const usersService = { findOne: jest.fn() };
  const voicingService = {
    getOrGenerateCopy: jest.fn(),
    generateDay2Copy: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    notifService.userClock.mockResolvedValue(clock('UTC'));
    notifService.isSlotTime.mockReturnValue(true);
    notifService.shouldReEngage.mockResolvedValue(true);
    notifService.sessionOneRecap.mockResolvedValue(null);
    notifService.checkPacingAllowed.mockResolvedValue(true);
    notifService.tokensSentToday.mockResolvedValue(new Set());
    notifService.todayWork.mockResolvedValue({
      activeGoals: 1,
      total: 1,
      pending: 1,
    });
    mockSend.mockResolvedValue([{ status: 'ok', id: 'ticket-1' }]);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationProcessor,
        { provide: NotificationsService, useValue: notifService },
        { provide: UsersService, useValue: usersService },
        { provide: NotificationVoicingService, useValue: voicingService },
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: getQueueToken(NOTIFICATION_QUEUE), useValue: queue },
      ],
    }).compile();

    processor = module.get(NotificationProcessor);
  });

  it('logs when a user has no push tokens instead of returning silently', async () => {
    const warn = jest
      .spyOn((processor as any).logger, 'warn')
      .mockImplementation(() => undefined);
    notifService.getTokens.mockResolvedValue([]);

    await processor.process(job());

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain(String(USER_ID));
  });

  // The push gap: task_due and weekly_review had copy but nothing sent them,
  // and the daily pushes went out whether or not there was anything to do.
  describe('which push a slot becomes', () => {
    const sentKinds = () =>
      notifService.recordSent.mock.calls.map((c) => c[1] as string);
    const work = (activeGoals: number, total: number, pending: number) =>
      notifService.todayWork.mockResolvedValue({ activeGoals, total, pending });

    beforeEach(() => {
      notifService.getTokens.mockResolvedValue([
        { token: 'ExponentPushToken[xxx]' },
      ]);
      usersService.findOne.mockResolvedValue({ id: USER_ID });
    });

    it.each([
      ['evening with open tasks', 'evening_check_in', [1, 2, 1], 'task_due'],
      [
        'evening with all answered',
        'evening_check_in',
        [1, 2, 0],
        'evening_check_in',
      ],
      ['evening on an empty day', 'evening_check_in', [1, 0, 0], null],
      ['morning with work due', 'morning_setup', [1, 1, 1], 'morning_setup'],
      ['morning with nothing due', 'morning_setup', [1, 0, 0], null],
      [
        'weekly review with an active goal',
        'weekly_review',
        [1, 0, 0],
        'weekly_review',
      ],
      // Everything paused or let go: the mentor really goes quiet.
      ['weekly review, all goals paused', 'weekly_review', [0, 0, 0], null],
      ['evening, all goals paused', 'evening_check_in', [0, 0, 0], null],
    ] as const)('%s', async (_, kind, [goals, total, pending], expected) => {
      work(goals, total, pending);
      await processor.process(job({ kind }));
      expect(sentKinds()).toEqual(expected ? [expected] : []);
    });

    // Queued up to a day ago: they may have come back, or paused everything.
    it.each([
      [true, ['re_engage']],
      [false, []],
    ])('re-checks a lapse at send time: %s', async (still, expected) => {
      notifService.shouldReEngage.mockResolvedValue(still);
      await processor.process(job({ kind: 're_engage' }));
      expect(sentKinds()).toEqual(expected);
      expect(mockSend).toHaveBeenCalledTimes(expected.length);
    });

    it("skips a push that fires at the wrong hour, leaving the day's slot", async () => {
      notifService.userClock.mockResolvedValue(clock('America/Los_Angeles'));
      notifService.isSlotTime.mockReturnValue(false);
      await processor.process(job());
      expect(notifService.isSlotTime).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'morning_setup' }),
        clock('America/Los_Angeles'),
      );
      expect(mockSend).not.toHaveBeenCalled();
      expect(sentKinds()).toEqual([]);
    });

    it('sends the resolved kind in the push data, which the app routes on', async () => {
      work(1, 1, 1);
      await processor.process(job({ kind: 'evening_check_in' }));
      expect(mockSend.mock.calls[0][0][0].data.kind).toBe('task_due');
    });
  });

  it('voices the copy from users.personalityId', async () => {
    notifService.getTokens.mockResolvedValue([
      { token: 'ExponentPushToken[xxx]', timezone: 'Europe/London' },
    ]);
    usersService.findOne.mockResolvedValue({
      id: USER_ID,
      personalityId: 'goggs',
    });
    voicingService.getOrGenerateCopy.mockResolvedValue({ body: 'GET UP.' });

    await processor.process(job());

    expect(usersService.findOne).toHaveBeenCalledWith(USER_ID);
    expect(voicingService.getOrGenerateCopy).toHaveBeenCalledWith(
      'goggs',
      'morning_setup',
      {},
    );
  });

  // PRD D12: the day-2 morning push quotes session one; any miss or failure
  // falls back to the normal copy path and the push still goes out.
  describe('day-2 morning push', () => {
    const recap = { goalTitle: 'Run a half marathon' };
    const sentBody = () => mockSend.mock.calls[0][0][0].body;

    beforeEach(() => {
      notifService.getTokens.mockResolvedValue([
        { token: 'ExponentPushToken[xxx]' },
      ]);
      notifService.userClock.mockResolvedValue(clock('Asia/Tokyo'));
      usersService.findOne.mockResolvedValue({
        id: USER_ID,
        personalityId: 'lyra',
      });
      voicingService.getOrGenerateCopy.mockResolvedValue({ body: 'NORMAL' });
    });

    it('sends the memory-aware copy on day 2', async () => {
      notifService.sessionOneRecap.mockResolvedValue(recap);
      voicingService.generateDay2Copy.mockResolvedValue(
        'Half marathon, day 2.',
      );

      await processor.process(job());

      expect(notifService.sessionOneRecap).toHaveBeenCalledWith(
        USER_ID,
        'Asia/Tokyo',
      );
      expect(voicingService.generateDay2Copy).toHaveBeenCalledWith(
        'lyra',
        recap,
      );
      expect(voicingService.getOrGenerateCopy).not.toHaveBeenCalled();
      expect(sentBody()).toBe('Half marathon, day 2.');
    });

    it('uses the normal copy when there is no session-one content', async () => {
      notifService.sessionOneRecap.mockResolvedValue(null);

      await processor.process(job());

      expect(voicingService.generateDay2Copy).not.toHaveBeenCalled();
      expect(sentBody()).toBe('NORMAL');
    });

    it('uses the normal copy when the day-2 AI call fails', async () => {
      notifService.sessionOneRecap.mockResolvedValue(recap);
      voicingService.generateDay2Copy.mockResolvedValue(null);

      await processor.process(job());

      expect(sentBody()).toBe('NORMAL');
    });

    it('never drops the push when the session-one lookup throws', async () => {
      notifService.sessionOneRecap.mockRejectedValue(new Error('db down'));

      await processor.process(job());

      expect(sentBody()).toBe('NORMAL');
    });

    it('only touches the morning slot', async () => {
      notifService.todayWork.mockResolvedValue({
        activeGoals: 1,
        total: 1,
        pending: 0,
      });

      await processor.process(job({ kind: 'evening_check_in' }));

      expect(notifService.sessionOneRecap).not.toHaveBeenCalled();
      expect(sentBody()).toBe('NORMAL');
    });
  });

  it('falls back only when the user genuinely has no personality', async () => {
    notifService.getTokens.mockResolvedValue([
      { token: 'ExponentPushToken[xxx]', timezone: 'UTC' },
    ]);
    usersService.findOne.mockResolvedValue({
      id: USER_ID,
      personalityId: null,
    });

    await processor.process(job());

    expect(voicingService.getOrGenerateCopy).not.toHaveBeenCalled();
  });

  describe('delivery tracking', () => {
    beforeEach(() => {
      notifService.getTokens.mockResolvedValue([
        { token: 'ExponentPushToken[xxx]', timezone: 'UTC' },
      ]);
      usersService.findOne.mockResolvedValue({ id: USER_ID });
    });

    it('schedules a receipt check for accepted tickets', async () => {
      await processor.process(job());

      expect(queue.add).toHaveBeenCalledWith(
        PUSH_RECEIPTS_JOB,
        { tickets: [{ id: 'ticket-1', token: 'ExponentPushToken[xxx]' }] },
        expect.objectContaining({ delay: expect.any(Number) }),
      );
    });

    it('does not re-push a token a retried job already reached', async () => {
      notifService.tokensSentToday.mockResolvedValue(
        new Set(['ExponentPushToken[xxx]']),
      );
      await processor.process(job());
      expect(mockSend).not.toHaveBeenCalled();
    });

    // A check-in moved to later the same evening is a new job. A phone that
    // registered in between must not make it a second push.
    it.each([
      ['another job for a slot already sent', 0, 0],
      ['a retry with a device left to reach', 1, 1],
    ])('%s', async (_, attemptsMade, sends) => {
      notifService.tokensSentToday.mockResolvedValue(
        new Set(['ExponentPushToken[old]']),
      );
      await processor.process({ ...job(), attemptsMade } as Job<any>);
      expect(mockSend).toHaveBeenCalledTimes(sends);
    });

    it('rethrows a failed send so BullMQ retries it', async () => {
      mockSend.mockRejectedValue(new Error('ECONNRESET'));

      await expect(processor.process(job())).rejects.toThrow('ECONNRESET');
      expect(notifService.recordSent).not.toHaveBeenCalled();
    });

    it('retires a token the ticket reports as unregistered', async () => {
      mockSend.mockResolvedValue([
        {
          status: 'error',
          message: 'gone',
          details: { error: 'DeviceNotRegistered' },
        },
      ]);

      await processor.process(job());

      expect(notifService.deactivateToken).toHaveBeenCalledWith(
        'ExponentPushToken[xxx]',
      );
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('retires a token the receipt reports as unregistered', async () => {
      mockReceipts.mockResolvedValue({
        'ticket-1': {
          status: 'error',
          message: 'gone',
          details: { error: 'DeviceNotRegistered' },
        },
        'ticket-2': { status: 'ok' },
      });

      await processor.process({
        name: PUSH_RECEIPTS_JOB,
        data: {
          tickets: [
            { id: 'ticket-1', token: 'ExponentPushToken[dead]' },
            { id: 'ticket-2', token: 'ExponentPushToken[live]' },
          ],
        },
      } as Job<any>);

      expect(notifService.deactivateToken).toHaveBeenCalledTimes(1);
      expect(notifService.deactivateToken).toHaveBeenCalledWith(
        'ExponentPushToken[dead]',
      );
    });
  });
});
