import { Alert } from 'react-native';
import { AxiosError } from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  clearOutbox,
  enqueueComplete,
  enqueueExplain,
  drainOutbox,
  isHelpShownSince,
} from '@/helpers/taskOutbox';
import { tasksService } from '@/services/tasks.service';

jest.mock('@/services/tasks.service', () => ({
  tasksService: {
    complete: jest.fn(),
    explain: jest.fn(),
  },
}));

const mockedTasks = tasksService as jest.Mocked<typeof tasksService>;

describe('taskOutbox', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
  });

  it('drains queued completions and reports the synced count', async () => {
    mockedTasks.complete.mockResolvedValue({} as any);
    await enqueueComplete('task-1', { moodScore: 3 } as any);
    await enqueueComplete('task-2', { moodScore: 4 } as any);

    const synced = await drainOutbox();

    expect(synced).toBe(2);
    expect(mockedTasks.complete).toHaveBeenCalledTimes(2);
    expect(await drainOutbox()).toBe(0); // queue is now empty
  });

  it('keeps failed entries queued for the next drain', async () => {
    mockedTasks.complete.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'));
    mockedTasks.explain.mockResolvedValue({} as any);
    await enqueueComplete('task-1', { moodScore: 3 } as any);
    await enqueueExplain('task-2', { reason: 'forgot' } as any);

    const synced = await drainOutbox();

    expect(synced).toBe(1); // explain succeeded, complete stayed queued
    mockedTasks.complete.mockResolvedValue({} as any);
    expect(await drainOutbox()).toBe(1); // retried successfully
  });

  const httpError = (status: number) =>
    new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, {
      status,
    } as any);

  it('treats 409 "already done" as synced and drops it', async () => {
    mockedTasks.complete.mockRejectedValue(httpError(409));
    await enqueueComplete('task-1', { moodScore: 3 } as any);
    expect(await drainOutbox()).toBe(1);
    expect(await drainOutbox()).toBe(0);
  });

  it('drops an entry the server rejects with a 4xx instead of retrying forever', async () => {
    mockedTasks.complete.mockRejectedValue(httpError(400));
    await enqueueComplete('task-1', { moodScore: 3 } as any);
    // Counted, so that the screens are refetched and lose its tick.
    expect(await drainOutbox()).toBe(1);
    mockedTasks.complete.mockClear();
    await drainOutbox();
    expect(mockedTasks.complete).not.toHaveBeenCalled();
  });

  // A 401 here means the token refresh failed on the network or a 5xx.
  it.each([401, 429])(
    'keeps the whole queue on a %s and stops asking until the next drain',
    async (status) => {
      mockedTasks.complete.mockRejectedValue(httpError(status));
      await enqueueComplete('task-1', { moodScore: 3 } as any);
      await enqueueExplain('task-2', { reason: 'forgot' } as any);

      expect(await drainOutbox()).toBe(0);
      expect(mockedTasks.complete).toHaveBeenCalledTimes(1);
      expect(mockedTasks.explain).not.toHaveBeenCalled();

      mockedTasks.complete.mockResolvedValue({} as any);
      mockedTasks.explain.mockResolvedValue({} as any);
      expect(await drainOutbox()).toBe(2);
    },
  );

  it('keeps an entry that got a 408', async () => {
    mockedTasks.complete.mockRejectedValue(httpError(408));
    await enqueueComplete('task-1', { moodScore: 3 } as any);
    await drainOutbox();
    mockedTasks.complete.mockResolvedValue({} as any);
    expect(await drainOutbox()).toBe(1);
  });

  it('sends when the user answered, not when it synced', async () => {
    const answered = Date.parse('2026-10-17T21:00:00Z');
    mockedTasks.complete.mockResolvedValue({} as any);
    mockedTasks.explain.mockResolvedValue({} as any);
    await enqueueComplete('task-1', { moodScore: 3 } as any, answered);
    await enqueueExplain('task-2', { reason: 'forgot' } as any, answered);
    await drainOutbox();
    const answeredAt = '2026-10-17T21:00:00.000Z';
    expect(mockedTasks.complete).toHaveBeenCalledWith('task-1', { moodScore: 3, answeredAt });
    expect(mockedTasks.explain).toHaveBeenCalledWith('task-2', { reason: 'forgot', answeredAt });
  });

  // An answer for yesterday's task, given today while offline.
  it('keeps the note, and the day an entry names itself', async () => {
    mockedTasks.explain.mockResolvedValue({} as any);
    const payload = {
      reason: 'forgot' as const,
      freeText: 'Phone died.',
      answeredAt: '2026-10-17T18:59:59.999Z',
    };
    await enqueueExplain('task-1', payload);
    await drainOutbox();
    expect(mockedTasks.explain).toHaveBeenCalledWith('task-1', payload);
  });

  // Offline, the sheet closed before the server could read the words.
  it('shows the resources when a queued note reads as a crisis', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockedTasks.explain
      .mockResolvedValueOnce({ mentorReaction: 'Tomorrow, then.' } as any)
      .mockResolvedValueOnce({ mentorReaction: 'Call or text 988', safetyFlag: true } as any);
    await enqueueExplain('task-1', { reason: 'forgot' });
    await enqueueExplain('task-2', { reason: 'couldnt', freeText: "can't go on" });
    const before = Date.now();
    expect(isHelpShownSince(before)).toBe(false);
    await drainOutbox();
    expect(isHelpShownSince(before)).toBe(true);
    expect(alert.mock.calls).toEqual([['You matter more than any goal', 'Call or text 988']]);
    alert.mockRestore();
  });

  it('keeps an entry enqueued while a drain is in flight', async () => {
    let release: (() => void) | undefined;
    mockedTasks.complete.mockImplementationOnce(
      () => new Promise((r) => (release = () => r({} as any))),
    );
    await enqueueComplete('task-1', { moodScore: 3 } as any);
    const draining = drainOutbox();
    const enqueued = enqueueExplain('task-2', { reason: 'forgot' } as any);
    while (!release) await new Promise((r) => setTimeout(r, 0));
    release();
    await Promise.all([draining, enqueued]);
    mockedTasks.explain.mockResolvedValue({} as any);
    expect(await drainOutbox()).toBe(1); // task-2 survived the first drain
  });

  it('does not queue an answer given before sign-out that fails after it', async () => {
    const tapped = Date.now() - 1000;
    await clearOutbox();
    await enqueueComplete('task-1', { moodScore: 3 } as any, tapped);
    await enqueueExplain('task-2', { reason: 'forgot' } as any, tapped);
    expect(await drainOutbox()).toBe(0);
    expect(mockedTasks.complete).not.toHaveBeenCalled();

    mockedTasks.complete.mockResolvedValue({} as any);
    await enqueueComplete('task-3', { moodScore: 3 } as any); // the next user's
    expect(await drainOutbox()).toBe(1);
  });

  it('returns 0 without touching the network when the queue is empty', async () => {
    expect(await drainOutbox()).toBe(0);
    expect(mockedTasks.complete).not.toHaveBeenCalled();
    expect(mockedTasks.explain).not.toHaveBeenCalled();
  });
});
