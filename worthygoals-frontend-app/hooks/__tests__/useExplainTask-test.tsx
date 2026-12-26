import { AxiosError } from 'axios';
import React from 'react';
import { renderHook, waitFor, act } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useExplainTask } from '@/hooks/useExplainTask';
import { tasksService } from '@/services/tasks.service';
import { goalsApiService } from '@/services/goals.service';
import { enqueueExplain } from '@/helpers/taskOutbox';
import { track, trackTaskAnswered } from '@/services/observability';

jest.mock('@/services/observability', () => ({
  track: jest.fn(),
  trackTaskAnswered: jest.fn(),
}));

const mockToast = jest.fn();
const mockError = jest.fn();
jest.mock('@/hooks/useToastNotification', () => ({
  useToast: () => ({ showInfoMessage: mockToast, showErrorMessage: mockError }),
}));

jest.mock('@/services/tasks.service', () => ({
  tasksService: { explain: jest.fn() },
}));

jest.mock('@/services/goals.service', () => ({ goalsApiService: { update: jest.fn() } }));

jest.mock('@/helpers/taskOutbox', () => ({
  ...jest.requireActual('@/helpers/taskOutbox'),
  enqueueExplain: jest.fn().mockResolvedValue(true),
}));

const mockedTasks = tasksService as jest.Mocked<typeof tasksService>;

describe('useExplainTask', () => {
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

  // F3: a skip changes today's counts + this week's per-goal counts, so both
  // the dashboard and the weekly review must invalidate — not just tasks.
  it('on success: invalidates tasks, dashboard and weekly-review', async () => {
    mockedTasks.explain.mockResolvedValue({
      mentorReaction: "Not today. Tomorrow you show up.",
      safetyFlag: false,
    } as any);
    const invalidateSpy = jest.spyOn(client, 'invalidateQueries');

    const { result } = renderHook(() => useExplainTask(), { wrapper });
    act(() => result.current.explain('t1', { reason: 'chose_not_to' } as any));

    await waitFor(() =>
      expect(result.current.mentorReaction).toBe(
        'Not today. Tomorrow you show up.',
      ),
    );
    const invalidatedKeys = invalidateSpy.mock.calls.map(
      ([f]) => (f as any).queryKey[0],
    );
    expect(invalidatedKeys).toEqual(
      expect.arrayContaining(['tasks', 'dashboard', 'weekly-review']),
    );
  });

  it('on error: queues the explanation in the offline outbox', async () => {
    // The request hangs for a minute, past midnight, before it gives up.
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    mockedTasks.explain.mockImplementation(async () => {
      clock.mockReturnValue(61_000);
      throw new AxiosError('Network Error', 'ERR_NETWORK');
    });
    const onSuccess = jest.fn();

    const { result } = renderHook(() => useExplainTask(onSuccess), { wrapper });
    act(() => result.current.explain('t1', { reason: 'forgot' } as any));

    await waitFor(() =>
      expect(enqueueExplain).toHaveBeenCalledWith('t1', { reason: 'forgot' }, 1_000),
    );
    clock.mockRestore();
    // A live request leaves the time to the server's clock.
    expect(mockedTasks.explain).toHaveBeenCalledWith('t1', { reason: 'forgot' });
    // Not recorded, so nothing is asked about it.
    expect(onSuccess).toHaveBeenCalledWith('t1', false, false);
    expect(result.current.recorded).toBe(false);
    expect(mockToast.mock.calls).toEqual([["Your answer is saved on this phone. It'll be sent as soon as it can be."]]);
  });

  describe('"Push harder"', () => {
    const update = goalsApiService.update as jest.Mock;
    const goal = (pushLevel: number) => ({ id: 'g1', pushLevel });
    const push = async (from: number) => {
      mockedTasks.explain.mockResolvedValue({ mentorReaction: 'Tomorrow.' } as any);
      const { result } = renderHook(() => useExplainTask(), { wrapper });
      act(() => result.current.explain('t1', { reason: 'forgot' }));
      await waitFor(() => expect(result.current.recorded).toBe(true));
      act(() => result.current.pushHarder(goal(from)));
      return result;
    };

    it.each([
      [0, 1],
      [3, 3],
    ])('raises level %i to %i and shows it at once', async (from, to) => {
      update.mockResolvedValue(goal(to));
      client.setQueryData(['goals'], [goal(from), { id: 'g2', pushLevel: 0 }]);
      await push(from);
      await waitFor(() => expect(update).toHaveBeenCalledWith('g1', { pushLevel: to }));
      await waitFor(() =>
        expect(client.getQueryData(['goals'])).toEqual([goal(to), { id: 'g2', pushLevel: 0 }]),
      );
    });

    it('says when it fails, and keeps the reaction', async () => {
      update.mockRejectedValue(new Error('offline'));
      const result = await push(0);
      await waitFor(
        () =>
          expect(mockError).toHaveBeenCalledWith(
            "Couldn't push harder this time. Your answer is saved.",
          ),
        { timeout: 4000 },
      );
      expect(result.current.mentorReaction).toBe('Tomorrow.');
    });
  });

  // The next task's sheet spun, and jumped when this one's reply came.
  it('names the task that is being sent', async () => {
    let reply!: (v: any) => void;
    mockedTasks.explain.mockReturnValue(new Promise((r) => (reply = r)));
    const { result } = renderHook(() => useExplainTask(), { wrapper });
    act(() => result.current.explain('t1', { reason: 'forgot' }));
    await waitFor(() => expect(result.current.submittingId).toBe('t1'));
    await act(async () => reply({}));
    await waitFor(() => expect(result.current.submittingId).toBeNull());
  });

  it('records task_answered with the miss reason and the reaction latency', async () => {
    mockedTasks.explain.mockResolvedValue({ mentorReaction: 'Tomorrow.', safetyFlag: false } as any);

    const { result } = renderHook(() => useExplainTask(), { wrapper });
    act(() => result.current.explain('t1', { reason: 'forgot', freeText: 'Phone died.' }));

    expect(trackTaskAnswered).toHaveBeenCalledWith({ outcome: 'not_done', miss_reason: 'forgot' });
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith('mentor_reaction_shown', {
        outcome: 'not_done',
        latency_ms: expect.any(Number),
      }),
    );
  });

  // Answered elsewhere, perhaps the other way: the tick has to give way.
  it('goes back to what the server has when it refuses the answer', async () => {
    mockedTasks.explain.mockRejectedValue(
      new AxiosError('x', 'ERR_BAD_REQUEST', undefined, undefined, { status: 409 } as any),
    );
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useExplainTask(), { wrapper });
    act(() => result.current.explain('t1', { reason: 'forgot' } as any));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['tasks'] }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard'] });
    expect(enqueueExplain).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
  });

  // The sheet is about the next task by then, with words in it.
  it.each([[false, null], [true, 'Call or text 988']])(
    'lets a late reply into the sheet only for the resources (crisis: %s)',
    async (safetyFlag, shown) => {
      const clock = jest.spyOn(Date, 'now').mockReturnValue(1_000);
      let reply!: (v: any) => void;
      mockedTasks.explain.mockReturnValue(new Promise((r) => (reply = r)));
      const onSuccess = jest.fn();
      const { result } = renderHook(() => useExplainTask(onSuccess), { wrapper });
      act(() => result.current.explain('t1', { reason: 'forgot' } as any));
      await waitFor(() => expect(mockedTasks.explain).toHaveBeenCalled());
      clock.mockReturnValue(2_000);
      act(() => result.current.clearReaction());
      await act(async () => reply({ mentorReaction: 'Call or text 988', safetyFlag }));
      clock.mockRestore();
      await waitFor(() => expect(onSuccess).toHaveBeenCalledWith('t1', safetyFlag, true));
      expect(result.current.mentorReaction).toBe(shown);
      expect(result.current.safetyFlag).toBe(safetyFlag);
      // Nor may the seriousness check of the first come up over the second.
      expect(result.current.recorded).toBe(safetyFlag);
    },
  );

  // 00:30 on Monday: Sunday's answer belongs to Sunday, whether it is sent now or queued.
  it('counts an answer for an earlier day on that day', async () => {
    jest.useFakeTimers({ now: new Date(2026, 9, 19, 0, 30), doNotFake: ['setTimeout', 'setInterval', 'setImmediate'] });
    mockedTasks.explain.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'));
    const { result } = renderHook(() => useExplainTask(), { wrapper });

    act(() => result.current.explain('t1', { reason: 'forgot', freeText: 'Phone died.' }, '2026-10-18'));
    const late = { ...{ reason: 'forgot', freeText: 'Phone died.' }, answeredAt: new Date(2026, 9, 18, 23, 59, 59, 999).toISOString() };
    await waitFor(() => expect(mockedTasks.explain).toHaveBeenCalledWith('t1', late));
    await waitFor(() => expect(enqueueExplain).toHaveBeenCalledWith('t1', late, Date.now()));

    act(() => result.current.explain('t2', { reason: 'forgot', freeText: 'Phone died.' }, '2026-10-19'));
    await waitFor(() => expect(mockedTasks.explain).toHaveBeenLastCalledWith('t2', { reason: 'forgot', freeText: 'Phone died.' }));
    jest.useRealTimers();
  });
});
