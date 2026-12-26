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
});
