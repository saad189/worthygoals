import React from 'react';
import { renderHook, waitFor, act } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useGoals } from '@/hooks/useGoals';
import { markTaskStatus, useTasks } from '@/hooks/useTasks';
import { goalsApiService } from '@/services/goals.service';
import { tasksService } from '@/services/tasks.service';
import { TaskItem } from '@/models';

jest.mock('@/services/tasks.service', () => ({
  tasksService: { list: jest.fn() },
}));
jest.mock('@/services/goals.service', () => ({ goalsApiService: { list: jest.fn() } }));

const mockedTasks = tasksService as jest.Mocked<typeof tasksService>;
const mockedGoals = goalsApiService as jest.Mocked<typeof goalsApiService>;

const TASK: TaskItem = {
  id: 't1',
  goalId: 'g1',
  title: 'Read 10 pages',
  status: 'pending',
  repeatFrequency: 'none',
  occurrenceIndex: 0,
  createdAt: '2026-06-13T10:00:00.000Z',
  updatedAt: '2026-06-13T10:00:00.000Z',
};

function wrapperFor(client: QueryClient) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const clients: QueryClient[] = [];
function trackedClient(client: QueryClient) {
  clients.push(client);
  return client;
}

describe('useTasks', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => clients.splice(0).forEach((c) => c.clear()));

  it('fetches on first mount (placeholderData must not suppress the fetch)', async () => {
    const client = trackedClient(new QueryClient({
      // Mirror production staleTime — this is the regression case where
      // initialData was treated as fresh cache and no fetch happened.
      defaultOptions: { queries: { retry: false, staleTime: 1000 * 60 * 5 } },
    }));
    mockedTasks.list.mockResolvedValue([TASK]);

    const { result } = renderHook(() => useTasks('g1'), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.tasks).toHaveLength(1));
    expect(mockedTasks.list).toHaveBeenCalledWith('g1');
    expect(result.current.tasks[0].title).toBe('Read 10 pages');
  });

  it('does not fetch when goalId is null', async () => {
    const client = trackedClient(new QueryClient({
      defaultOptions: { queries: { retry: false } },
    }));

    const { result } = renderHook(() => useTasks(null), {
      wrapper: wrapperFor(client),
    });

    expect(result.current.tasks).toEqual([]);
    expect(mockedTasks.list).not.toHaveBeenCalled();
  });

  // Pulling to refresh with no signal swapped the list for "Failed to load",
  // tasks that can be answered offline included.
  type Listed = { items: unknown[]; error: string | null; refetch: () => void };
  it.each<[string, unknown, () => Listed]>([
    ['tasks', mockedTasks.list, () => { const q = useTasks('g1'); return { ...q, items: q.tasks }; }],
    ['goals', mockedGoals.list, () => { const q = useGoals(); return { ...q, items: q.goals }; }],
  ])('keeps the %s it has when a refresh fails', async (_name, list, useList) => {
    const client = trackedClient(new QueryClient({
      defaultOptions: { queries: { retry: false } },
    }));
    (list as jest.Mock).mockResolvedValueOnce([TASK]).mockRejectedValue(new Error('offline'));

    const { result } = renderHook(useList, { wrapper: wrapperFor(client) });
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    act(() => void result.current.refetch());
    await waitFor(() => expect(client.getQueryCache().getAll()[0].state.status).toBe('error'));

    expect(result.current.items).toHaveLength(1);
    expect(result.current.error).toBeNull();
  });

  it('says so when there is nothing to show', async () => {
    const client = trackedClient(new QueryClient({
      defaultOptions: { queries: { retry: false } },
    }));
    mockedTasks.list.mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useTasks('g1'), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(result.current.error).toBe('Failed to load tasks'));
  });

  it('markTaskStatus rewrites the cached task status', async () => {
    const client = trackedClient(new QueryClient({
      defaultOptions: { queries: { retry: false } },
    }));
    mockedTasks.list.mockResolvedValue([TASK]);

    const { result } = renderHook(() => useTasks('g1'), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.tasks).toHaveLength(1));

    await act(() => markTaskStatus(client, 't1', 'completed'));

    await waitFor(() =>
      expect(result.current.tasks[0].status).toBe('completed'),
    );
  });

  // Offline, the today screen went on saying "One left".
  it.each([
    ["today's, done", 't1', 'completed', { completed: 2, total: 3 }, ['t2'], ['y1']],
    ["today's, skipped", 't1', 'skipped', { completed: 1, total: 2 }, ['t2'], ['y1']],
    ["yesterday's", 'y1', 'completed', { completed: 1, total: 3 }, ['t1', 't2'], []],
  ] as const)('markTaskStatus moves the today screen on: %s', async (_what, id, status, ring, today, yesterday) => {
    const client = trackedClient(new QueryClient());
    const row = (taskId: string) => ({ ...TASK, id: taskId });
    client.setQueryData(['dashboard'], {
      todaysTasks: [row('t1'), row('t2')],
      yesterdaysTasks: [row('y1')],
      weekCompletions: [0, 0, 0, 0, 0, 0, 0],
      todayProgress: { completed: 1, total: 3 },
    });
    await markTaskStatus(client, id, status);
    // Sent twice, it still counts once.
    await markTaskStatus(client, id, status);
    const day = client.getQueryData<any>(['dashboard']);
    expect(day.todayProgress).toEqual(ring);
    expect(day.todaysTasks.map((t: TaskItem) => t.id)).toEqual(today);
    expect(day.yesterdaysTasks.map((t: TaskItem) => t.id)).toEqual(yesterday);
  });

  // Offline, the week strip only filled once the answer was sent. December 2026:
  // the 21st is a Monday.
  const at = (date: number, hour = 12) => new Date(2026, 11, date, hour).getTime();
  it.each([
    ["Wednesday's", 23, 't1', 'completed', at(23), [1, 0, 1, 0, 0, 0, 0]],
    ["Wednesday's, skipped", 23, 't1', 'skipped', at(23), [1, 0, 0, 0, 0, 0, 0]],
    ["Tuesday's, on Wednesday", 23, 'y1', 'completed', at(22, 23), [1, 1, 0, 0, 0, 0, 0]],
    // A one-off done on Tuesday that the server has moved to today since.
    ["today's, done on Tuesday", 23, 't1', 'completed', at(22), [1, 1, 0, 0, 0, 0, 0]],
    ["Monday's", 21, 't1', 'completed', at(21), [2, 0, 0, 0, 0, 0, 0]],
    ["last Sunday's, on Monday", 21, 'y1', 'completed', at(20, 23), [1, 0, 0, 0, 0, 0, 0]],
    ["Sunday's", 27, 't1', 'completed', at(27, 23), [1, 0, 0, 0, 0, 0, 1]],
    ["Saturday's, on Sunday", 27, 'y1', 'completed', at(26, 23), [1, 0, 0, 0, 0, 1, 0]],
    ['one the server has as done', 23, 'done', 'completed', at(23), [1, 0, 0, 0, 0, 0, 0]],
  ] as const)('markTaskStatus counts a task on its day of the week, once: %s', async (_what, today, id, status, answeredAt, week) => {
    jest.useFakeTimers({ now: at(today, 23), doNotFake: ['setTimeout', 'setInterval', 'setImmediate'] });
    try {
      const client = trackedClient(new QueryClient());
      client.setQueryData(['dashboard'], {
        todaysTasks: [{ ...TASK, id: 't1' }, { ...TASK, id: 'done', status: 'completed' }],
        yesterdaysTasks: [{ ...TASK, id: 'y1' }],
        weekCompletions: [1, 0, 0, 0, 0, 0, 0],
        todayProgress: { completed: 1, total: 2 },
      });
      await markTaskStatus(client, id, status, answeredAt);
      await markTaskStatus(client, id, status, answeredAt);
      const day = client.getQueryData<any>(['dashboard']);
      expect(day.weekCompletions).toEqual(week);
      if (id === 'done') expect(day.todayProgress).toEqual({ completed: 1, total: 2 });
    } finally {
      jest.useRealTimers();
    }
  });

  // Stopped, it is never asked for again when the answer is queued, and the
  // today screen says "Nothing scheduled".
  it('markTaskStatus lets the first load of the day finish', async () => {
    const client = trackedClient(new QueryClient());
    let load!: (v: object) => void;
    const day = client.fetchQuery({
      queryKey: ['dashboard'],
      queryFn: () => new Promise((r) => (load = r)),
    });
    await markTaskStatus(client, 't1', 'completed');
    load({ todaysTasks: [] });
    await expect(day).resolves.toEqual({ todaysTasks: [] });
  });
});
