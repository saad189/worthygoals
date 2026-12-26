import { BadRequestException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ConversationsService } from '../conversations.service';
import { CreateConversationDto } from '../dto/create-conversation.dto';

describe('ConversationsService.create', () => {
  const mentorRepo = { exist: jest.fn() };
  const conversationRepo = {
    manager: { getRepository: () => mentorRepo },
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((x) => x),
    save: jest.fn((x) => Promise.resolve({ id: 'c1', ...x })),
  };
  const usersService = {
    findByAccountSub: jest.fn().mockResolvedValue({ id: 7 }),
  };
  const service = new ConversationsService(
    conversationRepo as any,
    {} as any,
    usersService as any,
  );

  beforeEach(() => jest.clearAllMocks());

  it('refuses a mentor that is not in the public, active catalogue', async () => {
    mentorRepo.exist.mockResolvedValue(false);
    await expect(
      service.create({ sub: 's', dto: { mentorId: 99 } as any }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(conversationRepo.save).not.toHaveBeenCalled();
  });

  // Outside the column's range the lookup itself raises: a 500.
  it('refuses a mentorId the column cannot hold', async () => {
    const errors = (mentorId: number) =>
      validate(plainToInstance(CreateConversationDto, { mentorId }));
    expect(await errors(2 ** 31)).toHaveLength(1);
    expect(await errors(0)).toHaveLength(1);
    expect(await errors(1)).toHaveLength(0);
  });

  it('creates a conversation with a listed mentor', async () => {
    mentorRepo.exist.mockResolvedValue(true);
    await expect(
      service.create({ sub: 's', dto: { mentorId: 1 } as any }),
    ).resolves.toMatchObject({ userId: 7, mentorId: 1 });
  });

  // The lookup used to be the only guard, so a double tap made two threads.
  it('returns the winning thread when a concurrent create hits the unique index', async () => {
    mentorRepo.exist.mockResolvedValue(true);
    const winner = { id: 'c-first', userId: 7, mentorId: 1 };
    conversationRepo.findOne
      .mockResolvedValueOnce(null) // the fast-path lookup missed
      .mockResolvedValueOnce(winner); // re-read after losing the insert
    conversationRepo.save.mockRejectedValueOnce(
      Object.assign(new Error('duplicate key'), { code: '23505' }),
    );

    await expect(
      service.create({ sub: 's', dto: { mentorId: 1 } as any }),
    ).resolves.toBe(winner);
  });
});

describe('ConversationsService.findAll', () => {
  const find = jest.fn().mockResolvedValue([]);
  const service = new ConversationsService(
    { find } as any,
    {} as any,
    { findByAccountSub: jest.fn().mockResolvedValue({ id: 7 }) } as any,
  );
  beforeEach(() => find.mockClear());

  // A word (NaN by now) dropped the filter; a huge id was a 500.
  it.each([NaN, 0, -1, 1.5, 2 ** 31])(
    'refuses mentorId %s',
    async (mentorId) => {
      await expect(
        service.findAll({ sub: 's', mentorId }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(find).not.toHaveBeenCalled();
    },
  );

  it('filters by a real one, and not at all without one', async () => {
    await service.findAll({ sub: 's', mentorId: 3 });
    await service.findAll({ sub: 's' });
    expect(find.mock.calls.map(([q]) => q.where)).toEqual([
      { userId: 7, mentorId: 3 },
      { userId: 7 },
    ]);
  });
});

// QA-40: the messages list's unread dot was hard-coded to "read".
describe('ConversationsService.markRead', () => {
  const conversationRepo = { update: jest.fn() };
  const service = new ConversationsService(
    conversationRepo as any,
    {} as any,
    { findByAccountSub: jest.fn().mockResolvedValue({ id: 7 }) } as any,
  );

  it("stamps the thread read, scoped to the caller's own conversations", async () => {
    conversationRepo.update.mockResolvedValue({ affected: 1 });
    await service.markRead({ id: 'c1', sub: 's' });
    const [where, set] = conversationRepo.update.mock.calls[0];
    expect(where).toEqual({ id: 'c1', userId: 7 });
    // The database's clock, like the messages it is compared with.
    expect(set.lastReadAt()).toBe('now()');
  });

  it("404s on a conversation that isn't the caller's", async () => {
    conversationRepo.update.mockResolvedValue({ affected: 0 });
    await expect(
      service.markRead({ id: 'someone-elses', sub: 's' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
