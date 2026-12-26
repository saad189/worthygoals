import { AxiosError } from 'axios';
import React from 'react';
import { renderHook, waitFor, act } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCompleteTask } from '@/hooks/useCompleteTask';
import { tasksService } from '@/services/tasks.service';
import { enqueueComplete } from '@/helpers/taskOutbox';
import { track, trackTaskAnswered } from '@/services/observability';

jest.mock('@/services/observability', () => ({
  track: jest.fn(),
  trackTaskAnswered: jest.fn(),
}));

const mockToast = jest.fn();
jest.mock('@/hooks/useToastNotification', () => ({
  useToast: () => ({ showInfoMessage: mockToast }),
}));

jest.mock('@/services/tasks.service', () => ({
  tasksService: { complete: jest.fn() },
}));

jest.mock('@/helpers/taskOutbox', () => ({
  ...jest.requireActual('@/helpers/taskOutbox'),
  enqueueComplete: jest.fn().mockResolvedValue(true),
}));

const mockedTasks = tasksService as jest.Mocked<typeof tasksService>;

describe('useCompleteTask', () => {
  let client: QueryClient;
  let wrapper: ({ children }: { children: React.ReactNode }) => React.JSX.Element;

  beforeEach(() => {
    jest.clearAllMocks();
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    wrapper = ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  });

  afterEach(() => client.clear());

  it('on success: surfaces the mentor reaction and invalidates tasks, dashboard, board and weekly-review', async () => {
    mockedTasks.complete.mockResolvedValue({
      mentorReaction: 'Knew you had it. Same time tomorrow.',
      safetyFlag: false,
    } as any);
    const invalidateSpy = jest.spyOn(client, 'invalidateQueries');
    const onSuccess = jest.fn();

    const { result } = renderHook(() => useCompleteTask(onSuccess), { wrapper });
    act(() => result.current.complete('t1', { moodScore: 4 } as any));

    await waitFor(() =>
      expect(result.current.mentorReaction).toBe(
        'Knew you had it. Same time tomorrow.',
      ),
    );
    const invalidatedKeys = invalidateSpy.mock.calls.map(
      ([f]) => (f as any).queryKey[0],
    );
    expect(invalidatedKeys).toEqual(
      expect.arrayContaining(['tasks', 'dashboard', 'board', 'weekly-review']),
    );
    expect(onSuccess).toHaveBeenCalledWith('t1', true);
  });

  it('on error: queues the completion in the offline outbox', async () => {
    // The request hangs for a minute, past midnight, before it gives up.
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    mockedTasks.complete.mockImplementation(async () => {
      clock.mockReturnValue(61_000);
      throw new AxiosError('Network Error', 'ERR_NETWORK');
    });
    const onSuccess = jest.fn();

    const { result } = renderHook(() => useCompleteTask(onSuccess), { wrapper });
    act(() => result.current.complete('t1', { moodScore: 2 } as any));

    await waitFor(() =>
      expect(enqueueComplete).toHaveBeenCalledWith('t1', { moodScore: 2 }, 1_000),
    );
    clock.mockRestore();
    // A live request leaves the time to the server's clock.
    expect(mockedTasks.complete).toHaveBeenCalledWith('t1', { moodScore: 2 });
    expect(onSuccess).toHaveBeenCalledWith('t1', false);
    expect(mockToast.mock.calls).toEqual([["Your answer is saved on this phone. It'll be sent as soon as it can be."]]);
    expect(result.current.mentorReaction).toBeNull();
  });

  it('clearReaction resets reaction state', async () => {
    mockedTasks.complete.mockResolvedValue({
      mentorReaction: 'Good.',
      safetyFlag: false,
    } as any);

    const { result } = renderHook(() => useCompleteTask(), { wrapper });
    act(() => result.current.complete('t1', { moodScore: 3 } as any));
    await waitFor(() => expect(result.current.mentorReaction).toBe('Good.'));

    act(() => result.current.clearReaction());
    expect(result.current.mentorReaction).toBeNull();
    expect(result.current.safetyFlag).toBe(false);
  });

  it('records task_answered on submit and mentor_reaction_shown with its latency', async () => {
    mockedTasks.complete.mockResolvedValue({ mentorReaction: 'Good.', safetyFlag: false } as any);

    const { result } = renderHook(() => useCompleteTask(), { wrapper });
    act(() => result.current.complete('t1', { moodScore: 3, reflection: 'private' } as any));

    expect(trackTaskAnswered).toHaveBeenCalledWith({ outcome: 'done' });
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith('mentor_reaction_shown', {
        outcome: 'done',
        latency_ms: expect.any(Number),
      }),
    );
  });

  it('records no mentor_reaction_shown when the safety flag replaces the reaction', async () => {
    mockedTasks.complete.mockResolvedValue({ mentorReaction: 'x', safetyFlag: true } as any);

    const { result } = renderHook(() => useCompleteTask(), { wrapper });
    act(() => result.current.complete('t1', { moodScore: 1 } as any));

    await waitFor(() => expect(result.current.safetyFlag).toBe(true));
    expect(track).not.toHaveBeenCalled();
  });

  // Answered elsewhere, perhaps the other way: the tick has to give way.
  it('goes back to what the server has when it refuses the answer', async () => {
    mockedTasks.complete.mockRejectedValue(
      new AxiosError('x', 'ERR_BAD_REQUEST', undefined, undefined, { status: 409 } as any),
    );
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useCompleteTask(), { wrapper });
    act(() => result.current.complete('t1', { moodScore: 2 } as any));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['tasks'] }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard'] });
    expect(enqueueComplete).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
  });

  // The sheet is about the next task by then, with words in it.
  it.each([[false, null], [true, 'Call or text 988']])(
    'lets a late reply into the sheet only for the resources (crisis: %s)',
    async (safetyFlag, shown) => {
      const clock = jest.spyOn(Date, 'now').mockReturnValue(1_000);
      let reply!: (v: any) => void;
      mockedTasks.complete.mockReturnValue(new Promise((r) => (reply = r)));
      const onSuccess = jest.fn();
      const { result } = renderHook(() => useCompleteTask(onSuccess), { wrapper });
      act(() => result.current.complete('t1', { moodScore: 2 } as any));
      await waitFor(() => expect(mockedTasks.complete).toHaveBeenCalled());
      clock.mockReturnValue(2_000);
      act(() => result.current.clearReaction());
      await act(async () => reply({ mentorReaction: 'Call or text 988', safetyFlag }));
      clock.mockRestore();
      await waitFor(() => expect(onSuccess).toHaveBeenCalledWith('t1', safetyFlag));
      expect(result.current.mentorReaction).toBe(shown);
      expect(result.current.safetyFlag).toBe(safetyFlag);
    },
  );

  // 00:30 on Monday: Sunday's answer belongs to Sunday, whether it is sent now or queued.
  it('counts an answer for an earlier day on that day', async () => {
    jest.useFakeTimers({ now: new Date(2026, 9, 19, 0, 30), doNotFake: ['setTimeout', 'setInterval', 'setImmediate'] });
    mockedTasks.complete.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'));
    const { result } = renderHook(() => useCompleteTask(), { wrapper });

    act(() => result.current.complete('t1', { moodScore: 3 }, '2026-10-18'));
    const late = { ...{ moodScore: 3 }, answeredAt: new Date(2026, 9, 18, 23, 59, 59, 999).toISOString() };
    await waitFor(() => expect(mockedTasks.complete).toHaveBeenCalledWith('t1', late));
    await waitFor(() => expect(enqueueComplete).toHaveBeenCalledWith('t1', late, Date.now()));

    act(() => result.current.complete('t2', { moodScore: 3 }, '2026-10-19'));
    await waitFor(() => expect(mockedTasks.complete).toHaveBeenLastCalledWith('t2', { moodScore: 3 }));
    jest.useRealTimers();
  });
});
