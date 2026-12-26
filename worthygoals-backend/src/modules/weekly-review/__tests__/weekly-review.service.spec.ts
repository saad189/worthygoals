import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Goal } from 'src/database/models';
import { AiGatewayService } from 'src/core/ai/gateway/ai-gateway.service';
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
        tasks: [{ completions: [completionAt(0)], explanations }],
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

    it('says nothing about reasons in a week without skips', async () => {
      goalRepo.find.mockResolvedValue([withSkips()]);
      await service.getReview(USER_SUB);
      expect(gateway.chat.mock.calls[0][0].messages).toEqual([
        { role: 'system', content: expect.stringContaining('is one day') },
        { role: 'user', content: expect.stringMatching(/Trend: up\.$/) },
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
          { completions: [], explanations: [completionAt(0), completionAt(0)] },
        ],
      }) as any;

    it('tells the model about the skips', async () => {
      goalRepo.find.mockResolvedValue([skippedTwice()]);
      await service.getReview(USER_SUB);
      expect(gateway.chat.mock.calls[0][0].messages.at(-1).content).toContain(
        'This week: whole task done 0 time(s), skipped 2 time(s); last week: done 0 time(s). Trend: flat.',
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
