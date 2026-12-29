/**
 * The morning: the phone still holds yesterday's day, and a task is answered on
 * the goal page before today's has loaded.
 */
import React from 'react';
import { AxiosError } from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { queuedAnswers } from '@/helpers/taskOutbox';
import DashboardService, { DashboardData } from '@/services/dashboard.service';
import { tasksService } from '@/services/tasks.service';
import { useCompleteTask } from '../useCompleteTask';
import { useExplainTask } from '../useExplainTask';
import useDashboard from '../useDashboard';
import { useOutboxDrain } from '../useOutboxDrain';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/services/UserService', () => ({ __esModule: true, default: {} }));
jest.mock('@/services/observability', () => ({ track: jest.fn(), trackTaskAnswered: jest.fn() }));
jest.mock('@/hooks/useToastNotification', () => ({ useToast: () => ({ showInfoMessage: jest.fn() }) }));
jest.mock('@/services/tasks.service', () => ({ tasksService: { complete: jest.fn(), explain: jest.fn() } }));
jest.mock('@/services/dashboard.service', () => ({
  __esModule: true,
  default: { getDashboard: jest.fn() },
}));

const YESTERDAY = Date.now() - 24 * 60 * 60 * 1000;
const offline = () => new AxiosError('Network Error', 'ERR_NETWORK');
const day = (...ids: string[]) =>
  ({
    todaysTasks: ids.map((id) => ({ id, status: 'pending' })),
    weekCompletions: [0, 0, 0, 0, 0, 0, 0],
    todayProgress: { completed: 0, total: ids.length },
  }) as never;
const ids = (tasks?: { id: string }[]) => tasks?.map((t) => t.id);

/** A request whose answer the test gives. */
const hold = (request: unknown) => {
  let settle!: { ok: (v: never) => void; fail: (e: Error) => void };
  (request as jest.Mock).mockReturnValue(new Promise((ok, fail) => (settle = { ok, fail })));
  return () => settle;
};

let client: QueryClient;
const open = () => {
  client = new QueryClient({
    // Its gc timers would keep jest alive.
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  client.setQueryData(['dashboard'], day('t1', 'old'), { updatedAt: YESTERDAY });
  client.setQueryData(['tasks', 'g1'], [{ id: 't1', status: 'pending' }], { updatedAt: YESTERDAY });
  return renderHook(
    () => {
      useOutboxDrain();
      return { today: useDashboard(), complete: useCompleteTask().complete, explain: useExplainTask().explain };
    },
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  ).result;
};
afterEach(async () => {
  client.clear();
  await AsyncStorage.clear();
});

it("offline, does not turn yesterday's day into today's", async () => {
  jest.mocked(DashboardService.getDashboard).mockRejectedValue(offline());
  jest.mocked(tasksService.complete).mockRejectedValue(offline());
  const app = open();
  await waitFor(() => expect(app.current.today.error).toBeTruthy());

  await act(async () => app.current.complete('t1', { moodScore: 3 } as never));
  await waitFor(async () => expect(await queuedAnswers()).toHaveLength(1));
  // Another screen loads: what is in the queue is shown on what was fetched.
  await act(() => client.fetchQuery({ queryKey: ['goals'], queryFn: async () => [] }));

  expect(app.current.today).toMatchObject({ data: null, loading: false, error: expect.any(String) });
  // Ticked, and still a list to fetch again.
  expect(client.getQueryState(['tasks', 'g1'])).toMatchObject({
    data: [{ id: 't1', status: 'completed' }],
    dataUpdatedAt: YESTERDAY,
  });
});

it.each(['before', 'after'])(
  "loads today when it arrives %s the answer is queued",
  async (order) => {
    const dashboard = hold(DashboardService.getDashboard);
    const answer = hold(tasksService.complete);
    const app = open();
    expect(app.current.today.loading).toBe(true);
    await act(async () => app.current.complete('t1', { moodScore: 3 } as never));
    await waitFor(() => expect(tasksService.complete).toHaveBeenCalled());

    const steps = [
      async () => dashboard().ok(day('t1', 't2')),
      async () => answer().fail(offline()),
    ];
    for (const step of order === 'before' ? steps : steps.reverse()) await act(step);
    await waitFor(async () => expect(await queuedAnswers()).toHaveLength(1));

    await waitFor(() => expect(app.current.today.loading).toBe(false));
    await waitFor(() => expect(ids(app.current.today.data?.todaysTasks)).toEqual(['t2']));
    expect(app.current.today.data?.todayProgress).toEqual({ completed: 1, total: 2 });
    expect(app.current.today.data?.weekCompletions[(new Date().getDay() + 6) % 7]).toBe(1);
  },
);

describe("yesterday's task, answered today", () => {
  const answerYesterdays = async (now: Date, yesterday: string) => {
    jest.useFakeTimers({ now, doNotFake: ['setTimeout', 'setInterval', 'setImmediate'] });
    jest.mocked(DashboardService.getDashboard).mockResolvedValue({
      ...(day('t1') as object),
      yesterdaysTasks: [{ id: 'y1', status: 'pending' }],
    } as never);
    const answer = hold(tasksService.complete);
    const app = open();
    await waitFor(() => expect(ids(app.current.today.data?.yesterdaysTasks)).toEqual(['y1']));
    await act(async () => app.current.complete('y1', { moodScore: 3 } as never, yesterday));
    await waitFor(() => expect(ids(app.current.today.data?.yesterdaysTasks)).toEqual([]));
    // From the cache: the screen draws a moment later.
    const week = () => client.getQueryData<DashboardData>(['dashboard'])?.weekCompletions;
    return { answer: answer(), week };
  };
  afterEach(() => jest.useRealTimers());

  it.each([
    ['Tuesday', new Date(2026, 11, 22, 9), '2026-12-21', [1, 0, 0, 0, 0, 0, 0]],
    ['Monday, when that was last week', new Date(2026, 11, 21, 9), '2026-12-20', [0, 0, 0, 0, 0, 0, 0]],
  ])('fills its own day of the week, queued or not: %s', async (_when, now, yesterday, week) => {
    const { answer, week: shown } = await answerYesterdays(now, yesterday);
    expect(shown()).toEqual(week);
    // Fetched before the server has the answer, the day has the task open once
    // more: while the answer is on its way, then with it in the queue.
    const refetch = () =>
      act(async () => {
        await client.refetchQueries({ queryKey: ['dashboard'] });
        await new Promise(setImmediate);
      });
    await refetch();
    await act(async () => answer.fail(offline()));
    await waitFor(async () => expect(await queuedAnswers()).toHaveLength(1));
    await waitFor(() => expect(shown()).toEqual(week));
    await refetch();
    expect(shown()).toEqual(week);
  });

  it('empties the day again when the server refuses the answer', async () => {
    const { answer, week } = await answerYesterdays(new Date(2026, 11, 22, 9), '2026-12-21');
    expect(week()).toEqual([1, 0, 0, 0, 0, 0, 0]);
    await act(async () =>
      answer.fail(new AxiosError('x', 'ERR_BAD_REQUEST', undefined, undefined, { status: 409 } as never)),
    );
    await waitFor(() => expect(week()).toEqual([0, 0, 0, 0, 0, 0, 0]));
  });
});

it('leaves out a skip that is queued after today has loaded', async () => {
  const dashboard = hold(DashboardService.getDashboard);
  const answer = hold(tasksService.explain);
  const app = open();
  await act(async () => app.current.explain('t1', { reason: 'forgot' } as never));
  await waitFor(() => expect(tasksService.explain).toHaveBeenCalled());

  await act(async () => dashboard().ok(day('t1', 't2')));
  await act(async () => answer().fail(offline()));
  await waitFor(() => expect(ids(app.current.today.data?.todaysTasks)).toEqual(['t2']));
  expect(app.current.today.data?.todayProgress).toEqual({ completed: 0, total: 1 });
});
