import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Goal } from 'src/database/models';
import { AiGatewayService } from 'src/core/ai/gateway/ai-gateway.service';
import { SafetyService } from 'src/core/safety/safety.service';
import { WeeklyReviewService } from '../weekly-review.service';
import { UsersService } from '../../users/users.service';

const USER_ID = 1;
const USER_SUB = 'cognito-sub-abc';

const DAY = 86_400_000;

/** A completion timestamp `daysAgo` before now. */
function completionAt(daysAgo: number) {
  return { createdAt: new Date(Date.now() - daysAgo * DAY) };
}

/** Build a goal whose single task carries the given completion timestamps. */
function goal(
  id: string,
  title: string,
  completions: { createdAt: Date }[],
  mentor?: { personalityId: string | null; name: string },
): Partial<Goal> {
  return {
    id,
    title,
    mentor: mentor as any,
    tasks: [{ completions } as any],
  };
}

describe('WeeklyReviewService', () => {
  let service: WeeklyReviewService;
  let goalRepo: { find: jest.Mock };
  let usersService: { findByAccountSub: jest.Mock };
  let gateway: { chat: jest.Mock };

  beforeEach(async () => {
    goalRepo = { find: jest.fn().mockResolvedValue([]) };
    usersService = {
      findByAccountSub: jest.fn().mockResolvedValue({ id: USER_ID }),
    };
    gateway = {
      chat: jest.fn(async (req) => ({
        text: `commentary from ${req.personalityId}`,
        model: 'gpt-4o-mini',
        provider: 'openai',
        tokensIn: 1,
        tokensOut: 1,
      })),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WeeklyReviewService,
        SafetyService,
        { provide: getRepositoryToken(Goal), useValue: goalRepo },
        { provide: UsersService, useValue: usersService },
        { provide: AiGatewayService, useValue: gateway },
      ],
    }).compile();

    service = module.get<WeeklyReviewService>(WeeklyReviewService);
  });

  it('throws NotFoundException when the user is not found', async () => {
    usersService.findByAccountSub.mockResolvedValue(null);
    await expect(service.getReview(USER_SUB)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('counts this-week vs last-week completions and marks the trend up', async () => {
    // today is always within this week; today−7d is always within last week.
    goalRepo.find.mockResolvedValue([
      goal(
        'g1',
        '5k run',
        [completionAt(0), completionAt(0), completionAt(7)],
        {
          personalityId: 'marcus',
          name: 'Marcus',
        },
      ),
    ]);

    const review = await service.getReview(USER_SUB);
    const row = review.goals[0];

    expect(row.thisWeekCount).toBe(2);
    expect(row.lastWeekCount).toBe(1);
    expect(row.delta).toBe(1);
    expect(row.trend).toBe('up');
    expect(row.danger).toBe(false);
    expect(review.onTrackCount).toBe(1);
    expect(review.totalGoals).toBe(1);
  });

  // "3 time(s)" of "Write 10 songs" came back as three songs, and two tasks
  // done in one day as two days.
  it('tells the model on how many days, however many were done in one', async () => {
    const [now, before] = [completionAt(0), completionAt(7)];
    goalRepo.find.mockResolvedValue([
      goal('g1', 'Write 10 songs', [now, now, before, before]),
      goal('g2', 'Write 10 songs', [now, now, before]),
    ]);
    const { goals } = await service.getReview(USER_SUB);
    expect(goals.map((g) => g.delta)).toEqual([0, 1]);
    const [same, more] = gateway.chat.mock.calls.map(
      ([request]: any) => request.messages.at(-1).content,
    );
    expect(same).toMatch(
      /done on 1 day\(s\), skipped 0 time\(s\); last week: done on 1 day\(s\)\. Trend: flat\.$/,
    );
    // The card says +1: not "the same as last week".
    expect(more).toMatch(/done on 1 day\(s\), skipped 0 time\(s\)\.$/);
  });

  describe('before Sunday', () => {
    // Karachi is UTC+5: Tuesday Oct 6 runs from 19:00Z to 19:00Z.
    const told = async (
      now: string,
      doneAt: string[],
      task: object = {},
      ...others: object[]
    ) => {
      jest.useFakeTimers({ now: new Date(now) });
      usersService.findByAccountSub.mockResolvedValue({
        id: USER_ID,
        timezone: 'Asia/Karachi',
      });
      goalRepo.find.mockResolvedValue([
        {
          id: 'g1',
          title: 'Walk',
          tasks: [
            {
              id: 't1',
              status: 'completed',
              repeatFrequency: 'daily',
              dueOn: '2026-10-05',
              completions: doneAt.map((d) => ({ createdAt: new Date(d) })),
              ...task,
            },
            ...others,
          ],
        },
      ]);
      const [row] = (await service.getReview(USER_SUB)).goals;
      jest.useRealTimers();
      return {
        row,
        prompt: JSON.stringify(gateway.chat.mock.lastCall[0].messages),
      };
    };
    const threeThenOne = [
      '2026-09-29T10:00Z',
      '2026-09-30T10:00Z',
      '2026-10-01T10:00Z',
      '2026-10-05T10:00Z',
    ];

    // On a Tuesday, 2 days of 2 against 3 last week: "One less than last week.
    // Hit four days next week."
    it.each([
      ['Tuesday', '2026-10-06T10:00:00Z', '5 day(s) of it are left', false],
      ['Saturday', '2026-10-10T18:59:00Z', '1 day(s) of it are left', false],
      ['Sunday', '2026-10-10T19:01:00Z', null, true],
    ])('knows on %s whether the week is over', async (_, now, left, down) => {
      const { prompt } = await told(now, threeThenOne);
      expect(prompt.includes('This week is not over')).toBe(left !== null);
      if (left) expect(prompt).toContain(left);
      expect(
        prompt.includes('last week: done on 3 day(s). Trend: down by 2.'),
      ).toBe(down);
    });

    it('has no line about fewer than last week when the model is down', async () => {
      gateway.chat.mockRejectedValue(new Error('model down'));
      const line = async (now: string) =>
        (await told(now, threeThenOne)).row.commentary;
      expect(await line('2026-10-06T10:00:00Z')).toMatch(/week is not over/);
      expect(await line('2026-10-11T10:00:00Z')).toMatch(/Fewer/);
    });

    // Days are Karachi's: Mon Sep 28 – Sun Oct 4, then Mon Oct 5 – Sun Oct 11.
    const noon = (day: string) => `2026-${day}T07:00Z`;
    const every = ['09-28', '09-29', '09-30', '10-01', '10-02', '10-03'];
    const open = (dueOn: string, id = 'open') => ({
      id,
      status: 'pending',
      repeatFrequency: 'daily',
      dueOn: `2026-${dueOn}`,
    });

    // The card read "-1" and pointed down on a Tuesday with nothing missed.
    it.each([
      // on, done, last week, still open today, change
      ['Tuesday, both done', '10-06', ['10-05', '10-06'], every, 0, 0],
      ['Tuesday, today open', '10-06', ['10-05'], every, 1, 0],
      ['Tuesday, today skipped', '10-06', ['10-05'], every, 0, -1],
      ['Wednesday, Tuesday missed', '10-07', ['10-05', '10-07'], every, 0, -1],
      ['the same, today open', '10-07', ['10-05'], every, 1, -1],
      ['ahead', '10-06', ['10-05', '10-06'], ['09-29', '10-02'], 0, 1],
      ['ahead, one more open', '10-06', ['10-05', '10-06'], ['09-28'], 1, 1],
      ['one of two done', '10-05', ['10-05'], ['09-28', '09-28'], 1, 0],
      ['one of two skipped', '10-05', [], ['09-28', '09-28'], 1, -1],
      ['both open', '10-05', [], ['09-28', '09-28'], 2, 0],
      // Doing today's does not undo the Monday that was missed.
      ['Tuesday, Monday missed', '10-06', [], ['09-28'], 1, -1],
      ['Sunday, over', '10-11', ['10-05'], [...every, '10-04'], 0, -6],
      ['Sunday, today open', '10-11', ['10-05'], [...every, '10-04'], 1, -5],
    ])(
      'sets %s against the same days of last week',
      async (_, on, done, last, openToday, change) => {
        const { row } = await told(
          noon(on),
          [...done, ...last].map(noon),
          {},
          ...Array.from({ length: openToday }, () => open(on)),
        );
        expect(row.delta).toBe(change);
        expect(row.trend).toBe(['down', 'flat', 'up'][Math.sign(change) + 1]);
        expect(row.lastWeekCount).toBe(last.length);
      },
    );

    it("takes the same days from the user's midnights", async () => {
      // Done at 12:30 on Monday, and last week at 00:30 on Tuesday.
      const done = ['2026-10-05T07:30Z', '2026-09-28T19:30Z'];
      const change = async (now: string) => (await told(now, done)).row.delta;
      expect(await change('2026-10-05T18:59:00Z')).toBe(1);
      expect(await change('2026-10-05T19:01:00Z')).toBe(0);
    });

    // Cairo's Friday Apr 24 2026 begins at 01:00: there is no midnight. An
    // answer given late for Thursday is dated 23:59:59.
    it('keeps a late evening on its own day when the clocks jump', async () => {
      jest.useFakeTimers({ now: new Date('2026-04-24T07:00Z') });
      usersService.findByAccountSub.mockResolvedValue({
        id: USER_ID,
        timezone: 'Africa/Cairo',
      });
      const done = ['04-16T20:00', '04-17T20:00', '04-23T21:59:59'];
      goalRepo.find.mockResolvedValue([
        {
          id: 'g1',
          title: 'Walk',
          tasks: [
            {
              id: 't1',
              status: 'completed',
              completions: done.map((d) => ({
                createdAt: new Date(`2026-${d}Z`),
              })),
            },
            { id: 't2', status: 'pending', dueOn: '2026-04-24' },
          ],
        },
      ]);
      const [row] = (await service.getReview(USER_SUB)).goals;
      jest.useRealTimers();
      expect(row.delta).toBe(0);
    });

    // Level or ahead by Tuesday is not yet "same as" or "more than last week".
    it.each([
      ['level', '10-06', ['10-05', '10-06'], every, 0],
      ['ahead', '10-06', ['10-05', '10-06'], ['09-29', '10-01', '10-02'], 0],
      ['Sunday, today open', '10-11', ['10-05'], ['09-28', '10-04'], 1],
      ['the same, a day behind', '10-11', ['10-05'], ['09-28', '09-29'], 1],
    ])(
      'leaves the rest of last week out: %s',
      async (_, on, done, last, openToday) => {
        gateway.chat.mockRejectedValue(new Error('model down'));
        const { row, prompt } = await told(
          noon(on),
          [...done, ...last].map(noon),
          {},
          ...Array.from({ length: openToday }, () => open(on)),
        );
        expect(row.commentary).toMatch(/week is not over/);
        expect(prompt).not.toContain('last week: done');
      },
    );

    // The reminder comes on Sunday evening, often with today's task still open.
    it.each([
      ['open', 1, true],
      ['done', 0, false],
    ])(
      "points to today on a Sunday with today's task %s",
      async (_, openToday, today) => {
        const { prompt } = await told(
          noon('10-11'),
          [noon('10-05')],
          {},
          ...Array.from({ length: openToday }, () => open('10-11')),
        );
        expect(prompt.includes('point them to today')).toBe(today);
        expect(prompt).not.toContain('nothing got done');
      },
    );

    // A weekly goal done on Monday was asked for again before Sunday.
    it.each([
      ['daily', undefined, false],
      ['weekly', undefined, true],
      ['weekly', [1, 2], true],
      ['weekly', [1, 5], false],
      ['monthly', undefined, true],
    ])(
      'knows when a %s task (%p) done on Monday is done for the week',
      async (repeatFrequency, repeatDays, doneForNow) => {
        const { prompt } = await told(
          '2026-10-07T10:00:00Z',
          ['2026-10-05T10:00Z'],
          { repeatFrequency, repeatDays },
        );
        expect(prompt.includes('nothing more of this goal is due')).toBe(
          doneForNow,
        );
        expect(prompt.includes('to the rest of this week')).toBe(!doneForNow);
      },
    );

    const wednesday = async (task: object, ...others: object[]) =>
      (
        await told(
          '2026-10-07T10:00:00Z',
          ['2026-10-05T10:00Z'],
          task,
          ...others,
        )
      ).prompt.includes('to the rest of this week');

    it('looks only at the newest day of a habit', async () => {
      const weekly = { repeatFrequency: 'weekly', status: 'completed' };
      const next = { ...weekly, status: 'pending', dueOn: '2026-10-12' };
      // Resumed on Monday; before the pause it fell on Fridays.
      expect(
        await wednesday(
          { ...weekly, parentTaskId: 't0' },
          { ...weekly, id: 't0', dueOn: '2026-09-25' },
          { ...next, id: 't2', parentTaskId: 't1' },
        ),
      ).toBe(false);
      // Mondays and Fridays, with this Friday deleted.
      expect(
        await wednesday(
          { ...weekly, repeatDays: [1, 5] },
          { ...next, repeatDays: [1, 5], id: 't2', parentTaskId: 't1' },
        ),
      ).toBe(false);
    });

    it.each([
      ['open on Thursday', '2026-10-08', true],
      ['open next Monday', '2026-10-12', false],
      ["yesterday's, before the job", '2026-10-06', true],
    ])('counts another one-off: %s', async (_, dueOn, more) => {
      const oneOff = { id: 't2', repeatFrequency: 'none', status: 'pending' };
      expect(
        await wednesday({ repeatFrequency: 'none' }, { ...oneOff, dueOn }),
      ).toBe(more);
    });

    // "One day. That's progress, but it's not enough. Push harder next week.",
    // said of a passport renewed on Monday.
    describe('with nothing of the goal left to do', () => {
      const FINISHED = 'nothing of it is left';
      const once = { repeatFrequency: 'none' };
      const wed = '2026-10-07T10:00:00Z';
      const monday = ['2026-10-05T10:00Z'];

      it.each([
        ['midweek', wed],
        ['on Sunday', '2026-10-11T10:00:00Z'],
      ])('tells the mentor that it is done, %s', async (_, now) => {
        const { row, prompt } = await told(now, monday, once);
        expect(prompt).toContain(FINISHED);
        // No counts to call too few, and no week to go on with.
        expect(prompt).not.toMatch(/day\(s\)|This week is not over/);
        expect(row).toMatchObject({ delta: 1, trend: 'up', danger: false });
      });

      it.each([
        ['marcus', /set here is done/],
        ['lyra', /this one is done/],
        ['goggs', /NOTHING LEFT/],
      ])('says so for %s when the model is down', async (id, line) => {
        gateway.chat.mockRejectedValue(new Error('model down'));
        jest.useFakeTimers({ now: new Date(wed) });
        const task = { id: 't1', status: 'completed', ...once };
        goalRepo.find.mockResolvedValue([
          {
            ...goal('g1', 'Renew my passport', [], {
              personalityId: id,
              name: id,
            }),
            tasks: [{ ...task, completions: [{ createdAt: monday[0] }] }],
          },
        ]);
        const { goals } = await service.getReview(USER_SUB);
        jest.useRealTimers();
        expect(goals[0].commentary).toMatch(line);
      });

      const daily = { repeatFrequency: 'daily' };
      const next = (task: object) => ({
        id: 't2',
        parentTaskId: 't1',
        dueOn: '2026-10-06',
        ...task,
      });
      it.each([
        // the task done on Monday, another row, finished
        ['a habit', daily, [], false],
        ['a one-off still open', once, [{ ...open('10-12'), ...once }], false],
        ['a habit beside it', once, [open('10-08')], false],
        [
          'a one-off skipped, with its retry',
          { ...once, status: 'skipped' },
          [next({ ...once, status: 'pending' })],
          false,
        ],
        [
          'a one-off skipped, its retry deleted',
          once,
          [{ ...once, id: 't2', status: 'skipped', dueOn: '2026-10-06' }],
          false,
        ],
        [
          'a one-off skipped, then done',
          { ...once, status: 'skipped' },
          [next({ ...once, status: 'completed' })],
          true,
        ],
        [
          'a habit turned to once and done, with a day missed',
          { ...daily, status: 'pending' },
          [next({ ...once, status: 'completed' })],
          true,
        ],
        [
          'the same, with today still open',
          { ...daily, status: 'pending', dueOn: '2026-10-07' },
          [next({ ...once, status: 'completed', dueOn: '2026-10-08' })],
          false,
        ],
      ])('knows %s', async (_, task, others, finished) => {
        const { prompt } = await told(wed, monday, task, ...others);
        expect(prompt.includes(FINISHED)).toBe(finished);
      });

      it.each([
        ['last week', '2026-10-05'],
        // Done on Sunday, but the answer came in after the hourly job.
        ['on Sunday and sent on Monday', '2026-10-12'],
      ])('says so without a mentor when done %s', async (_, dueOn) => {
        jest.useFakeTimers({ now: new Date('2026-10-14T10:00:00Z') });
        const done = { ...once, id: 't1', status: 'completed', dueOn };
        goalRepo.find.mockResolvedValue([
          {
            ...goal('g1', 'Renew my passport', []),
            tasks: [{ ...done, completions: [{ createdAt: '2026-10-11' }] }],
          },
        ]);
        const [row] = (await service.getReview(USER_SUB)).goals;
        jest.useRealTimers();
        expect(row).toMatchObject({
          commentary: 'Everything set for this goal is done.',
          danger: false,
        });
        expect(gateway.chat).not.toHaveBeenCalled();
      });

      it('never says so under a title that reads as a crisis', async () => {
        jest.useFakeTimers({ now: new Date('2026-10-14T10:00:00Z') });
        const done = {
          ...once,
          id: 't1',
          status: 'completed',
          dueOn: '2026-10-05',
        };
        goalRepo.find.mockResolvedValue([
          { ...goal('g1', 'Stop thinking I want to die', []), tasks: [done] },
        ]);
        const [row] = (await service.getReview(USER_SUB)).goals;
        jest.useRealTimers();
        expect(row).toMatchObject({
          safetyFlag: true,
          commentary: expect.stringContaining('988'),
        });
      });
    });

    it("counts the user's days, not UTC's", async () => {
      // 00:30 and 10:30 on the same Tuesday in Karachi.
      const { prompt } = await told('2026-10-06T10:00:00Z', [
        '2026-10-05T19:30Z',
        '2026-10-06T05:30Z',
      ]);
      expect(prompt).toContain('done on 1 day(s)');
    });
  });

  it('answers a title that reads as a crisis with the help lines, not a mentor', async () => {
    goalRepo.find.mockResolvedValue([
      goal('g1', 'Stop thinking I want to die', [completionAt(0)], {
        personalityId: 'goggs',
        name: 'Goggs',
      }),
    ]);

    const review = await service.getReview(USER_SUB);

    expect(gateway.chat).not.toHaveBeenCalled();
    expect(review.goals[0]).toMatchObject({
      safetyFlag: true,
      commentary: expect.stringContaining('988'),
    });
  });

  it('flags a goal with no completions this week as danger / down', async () => {
    goalRepo.find.mockResolvedValue([
      goal('g2', 'sleep by 11', [completionAt(7)], {
        personalityId: 'lyra',
        name: 'Lyra',
      }),
    ]);

    const review = await service.getReview(USER_SUB);
    const row = review.goals[0];

    expect(row.thisWeekCount).toBe(0);
    expect(row.lastWeekCount).toBe(1);
    expect(row.trend).toBe('down');
    expect(row.danger).toBe(true);
    expect(review.onTrackCount).toBe(0);
  });

  // Signed on Saturday for Tuesdays and Thursdays: Sunday's review was red and
  // told by the mentor that nothing got done. Oct 3 2026 is a Saturday.
  it.each([
    ['2026-10-06', false], // still to come
    ['2026-09-24', false], // last week's
    ['2026-10-01', true], // Thursday, unanswered
  ])('with only a task due on %s, danger is %s', async (dueOn, danger) => {
    jest.useFakeTimers({ now: new Date('2026-10-04T18:00:00Z') });
    goalRepo.find.mockResolvedValue([
      { id: 'g1', title: 'Swim', tasks: [{ dueOn }] },
    ]);
    const review = await service.getReview(USER_SUB);
    jest.useRealTimers();
    expect(review.goals[0].danger).toBe(danger);
    expect(review.onTrackCount).toBe(danger ? 0 : 1);
    expect(gateway.chat).toHaveBeenCalledTimes(danger ? 1 : 0);
    if (!danger)
      expect(review.goals[0].commentary).toBe(
        'Nothing has been due so far this week.',
      );
  });

  // A goal made at noon was red the same afternoon. Days are the user's: in
  // Karachi (UTC+5) Sunday Oct 4 ends at 19:00 UTC.
  describe("a task on the user's today", () => {
    const at = async (now: string, ...tasks: object[]) => {
      usersService.findByAccountSub.mockResolvedValue({
        id: USER_ID,
        timezone: 'Asia/Karachi',
      });
      goalRepo.find.mockResolvedValue([{ id: 'g1', title: 'Swim', tasks }]);
      jest.useFakeTimers({ now: new Date(now) });
      const review = await service.getReview(USER_SUB);
      jest.useRealTimers();
      return review;
    };
    const open = (dueOn: string) => ({ dueOn, status: 'pending' });

    it.each([
      ['Sunday evening', '2026-10-04T18:59:00Z', ['2026-10-04']],
      [
        'Monday, with Sunday missed',
        '2026-10-04T19:01:00Z',
        ['2026-10-04', '2026-10-05'],
      ],
    ])('is not held against them while open: %s', async (_, now, days) => {
      const review = await at(now, ...days.map(open));
      expect(review.onTrackCount).toBe(1);
      expect(review.goals[0]).toMatchObject({
        danger: false,
        commentary: 'Nothing to count yet. Today is still open.',
      });
      expect(gateway.chat).not.toHaveBeenCalled();
    });

    it('counts as missed from their midnight', async () => {
      const day = await at('2026-10-06T18:59:00Z', open('2026-10-06'));
      const night = await at('2026-10-06T19:01:00Z', open('2026-10-06'));
      expect([day, night].map((r) => r.goals[0].danger)).toEqual([false, true]);
    });

    it('counts once it is answered', async () => {
      const now = '2026-10-06T10:00:00Z';
      const review = await at(now, {
        dueOn: '2026-10-06',
        status: 'skipped',
        explanations: [{ createdAt: new Date(now), reason: 'forgot' }],
      });
      expect(review.goals[0].danger).toBe(true);
    });

    // The job moves an unanswered one-off to today every night, so a goal left
    // for weeks read "Nothing to count yet" and was on track.
    describe('an open one-off', () => {
      const oneOff = (dueOn: string, createdAt: string) => ({
        ...open(dueOn),
        repeatFrequency: 'none',
        createdAt: new Date(createdAt),
      });

      it.each([
        // now, due, made, missed
        ['a day passed', '2026-10-06T10:00Z', '10-06', '10-05T10:00Z', true],
        ['last on Sunday', '2026-10-04T18:59Z', '10-04', '10-02T10:00Z', true],
        ['new week', '2026-10-04T19:01Z', '10-05', '09-20T10:00Z', false],
        // Tuesday 00:10 in Karachi, still Monday in UTC.
        ['made today', '2026-10-06T10:00Z', '10-06', '10-05T19:10Z', false],
        // Wednesday 00:01: before the hourly job moves it, and after.
        ['before the job', '2026-10-06T19:01Z', '10-06', '10-06T10:00Z', true],
        ['after the job', '2026-10-06T19:01Z', '10-07', '10-06T10:00Z', true],
      ])('%s', async (_, now, due, made, danger) => {
        const task = oneOff(`2026-${due}`, `2026-${made}`);
        const review = await at(now, task);
        expect(review.goals[0].danger).toBe(danger);
      });

      it("is not missed on Monday as the retry of Sunday's skip", async () => {
        const review = await at(
          '2026-10-05T04:00:00Z',
          {
            dueOn: '2026-10-04',
            status: 'skipped',
            repeatFrequency: 'none',
            explanations: [
              { createdAt: new Date('2026-10-04T15:00Z'), reason: 'forgot' },
            ],
          },
          oneOff('2026-10-05', '2026-10-04T15:00Z'),
        );
        expect(review.goals[0].danger).toBe(false);
      });

      // Its row is made the day before it is due, or a week before.
      it('is not how a repeating task is read', async () => {
        const review = await at('2026-10-06T10:00:00Z', {
          ...oneOff('2026-10-06', '2026-09-29T10:00Z'),
          repeatFrequency: 'weekly',
        });
        expect(review.goals[0].danger).toBe(false);
      });

      // Thursday's swim, set to once: its row was made the Thursday before.
      it.each([
        ['on its day', '2026-10-08', false],
        ['the day after', '2026-10-09', true],
      ])('that was a weekly habit, %s', async (_, today, danger) => {
        const review = await at(
          `${today}T10:00:00Z`,
          { ...open('2026-10-01'), id: 'a', repeatFrequency: 'weekly' },
          { ...oneOff(today, '2026-10-01T10:00Z'), parentTaskId: 'a' },
        );
        expect(review.goals[0].danger).toBe(danger);
      });

      it('is something the mentor knows can still be done today', async () => {
        const told = () =>
          JSON.stringify(gateway.chat.mock.lastCall[0].messages).includes(
            'still open today',
          );
        await at(
          '2026-10-06T10:00:00Z',
          oneOff('2026-10-06', '2026-10-05T10:00Z'),
        );
        expect(told()).toBe(true);
        await at('2026-10-06T10:00:00Z', open('2026-10-05'));
        expect(told()).toBe(false);
        // The line says that nothing got done.
        await at('2026-10-06T10:00:00Z', {
          ...oneOff('2026-10-06', '2026-10-05T10:00Z'),
          completions: [{ createdAt: new Date('2026-10-05T10:00Z') }],
        });
        expect(told()).toBe(false);
      });
    });
  });

  it("resolves the goal's mentor and falls back to marcus when none is set", async () => {
    goalRepo.find.mockResolvedValue([
      goal('g3', 'lift', [completionAt(0)], {
        personalityId: 'goggs',
        name: 'Goggs',
      }),
      goal('g4', 'read', [completionAt(0)], undefined),
    ]);

    const review = await service.getReview(USER_SUB);

    expect(review.goals[0].mentorPersonalityId).toBe('goggs');
    expect(review.goals[1].mentorPersonalityId).toBe('marcus');
    expect(review.goals[1].mentorName).toBe('Marcus');
    // One in-voice commentary call per goal, tagged weekly.review.
    expect(gateway.chat).toHaveBeenCalledTimes(2);
    expect(gateway.chat.mock.calls[0][0].event).toBe('weekly.review');
  });

  it('falls back to a template line when the AI call fails', async () => {
    gateway.chat.mockRejectedValue(new Error('model down'));
    goalRepo.find.mockResolvedValue([
      goal('g5', 'cold shower', [completionAt(0)], {
        personalityId: 'goggs',
        name: 'Goggs',
      }),
    ]);

    const review = await service.getReview(USER_SUB);
    expect(review.goals[0].commentary.length).toBeGreaterThan(0);
    expect(review.goals[0].commentary).not.toContain('commentary from');
  });

  describe('why the week had skips', () => {
    const skip = (reason: string, daysAgo = 0) => ({
      ...completionAt(daysAgo),
      reason,
      freeText: 'my private reason',
    });
    const withSkips = (...explanations: object[]) =>
      ({
        id: 'g7',
        title: 'run',
        tasks: [
          { status: 'completed', completions: [completionAt(0)] },
          { status: 'skipped', explanations },
        ],
      }) as any;

    it("counts this week's reasons, for the app and the mentor, never the words", async () => {
      goalRepo.find.mockResolvedValue([
        withSkips(
          skip('forgot'),
          skip('forgot'),
          skip('chose_not_to'),
          skip('couldnt', 7), // last week's
        ),
      ]);
      const review = await service.getReview(USER_SUB);

      expect(review.goals[0].skipReasons).toEqual({
        couldnt: 0,
        forgot: 2,
        chose_not_to: 1,
      });
      const [request] = gateway.chat.mock.calls[0];
      expect(request.messages.at(-1).content).toContain(
        'Reasons given for the skips: forgot: 2, chose not to: 1.',
      );
      expect(JSON.stringify([review, request])).not.toContain('private');
    });

    // The row read "1 skip: chose not to." for a task that was done after all.
    it('forgets the skip of a task done after all', async () => {
      const week = withSkips(skip('chose_not_to'));
      week.tasks[1].status = 'completed';
      goalRepo.find.mockResolvedValue([week]);
      const review = await service.getReview(USER_SUB);
      expect(review.goals[0].skipReasons?.chose_not_to).toBe(0);
      expect(gateway.chat.mock.calls[0][0].messages.at(-1).content).toContain(
        'skipped 0 time(s)',
      );
    });

    it('says nothing about reasons in a week without skips', async () => {
      jest.useFakeTimers({ now: new Date('2026-10-04T12:00:00Z') }); // Sunday
      goalRepo.find.mockResolvedValue([withSkips()]);
      await service.getReview(USER_SUB);
      jest.useRealTimers();
      expect(gateway.chat.mock.calls[0][0].messages).toEqual([
        { role: 'system', content: expect.stringContaining('is one day') },
        { role: 'user', content: expect.stringMatching(/Trend: up by 1\.$/) },
      ]);
    });
  });

  // QA-34: 0 done + 2 skips is trend `flat` (0 vs 0), and Lyra said
  // "A steady week. That counts too."
  describe('a week with nothing done', () => {
    const skippedTwice = () =>
      ({
        id: 'g6',
        title: 'journal',
        mentor: { personalityId: 'lyra', name: 'Lyra' },
        tasks: [
          {
            status: 'skipped',
            explanations: [completionAt(0), completionAt(0)],
          },
        ],
      }) as any;

    it('tells the model about the skips', async () => {
      goalRepo.find.mockResolvedValue([skippedTwice()]);
      await service.getReview(USER_SUB);
      expect(gateway.chat.mock.calls[0][0].messages.at(-1).content).toContain(
        'This week: whole task done on 0 day(s), skipped 2 time(s); last week: done on 0 day(s). Trend: flat.',
      );
    });

    it('does not fall back to "steady" copy', async () => {
      gateway.chat.mockRejectedValue(new Error('model down'));
      goalRepo.find.mockResolvedValue([skippedTwice()]);
      const [row] = (await service.getReview(USER_SUB)).goals;
      expect(row.trend).toBe('flat');
      expect(row.commentary).not.toMatch(/steady/i);
    });
  });
});
