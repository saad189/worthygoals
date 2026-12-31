/**
 * Back online with an answer in the queue: the server is asked for the day
 * before it has been told, and waits for the mentor before it says it has it.
 */
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { enqueueComplete, enqueueExplain } from '@/helpers/taskOutbox';
import { tasksService } from '@/services/tasks.service';
import { useOutboxDrain } from '../useOutboxDrain';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/services/UserService', () => ({ __esModule: true, default: {} }));
jest.mock('@/services/tasks.service', () => ({
  tasksService: { complete: jest.fn(), explain: jest.fn() },
}));

beforeEach(() => {
  jest.useFakeTimers({
    now: new Date(2026, 11, 23, 12), // a Wednesday
    doNotFake: ['setTimeout', 'setInterval', 'setImmediate'],
  });
});
afterEach(() => jest.useRealTimers());

it('keeps the tick on a refreshed day until the server has the answer', async () => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  renderHook(() => useOutboxDrain(), { wrapper });
  await act(async () => undefined);
  // Answered yesterday; the server has moved it to today since.
  const yesterday = Date.now() - 24 * 60 * 60 * 1000;
  await enqueueComplete('t1', { moodScore: 3 } as never, yesterday);
  await enqueueExplain('t2', { reason: 'forgot' } as never);
  let reply!: (v: object) => void;
  (tasksService.complete as jest.Mock).mockReturnValue(new Promise((r) => (reply = r)));
  (tasksService.explain as jest.Mock).mockResolvedValue({});

  const rows = ['t1', 't2', 't3'].map((id) => ({ id, status: 'pending' }));
  await act(async () => {
    await client.fetchQuery({ queryKey: ['tasks', 'g1'], queryFn: async () => rows });
    await client.fetchQuery({
      queryKey: ['dashboard'],
      queryFn: async () => ({
        todaysTasks: rows,
        weekCompletions: [1, 0, 0, 0, 0, 0, 0],
        todayProgress: { completed: 0, total: 3 },
      }),
    });
  });

  await waitFor(() => expect(tasksService.complete).toHaveBeenCalledTimes(1));
  const day = client.getQueryData<any>(['dashboard']);
  expect(day.todaysTasks.map((t: { id: string }) => t.id)).toEqual(['t3']);
  expect(day.todayProgress).toEqual({ completed: 1, total: 2 });
  expect(day.weekCompletions).toEqual([1, 1, 0, 0, 0, 0, 0]);
  expect(client.getQueryData<any>(['tasks', 'g1']).map((t: { status: string }) => t.status)).toEqual([
    'completed',
    'skipped',
    'pending',
  ]);

  // Sent: what the server says next stands.
  await act(async () => reply({}));
  await act(() =>
    client.fetchQuery({ queryKey: ['tasks', 'g1'], queryFn: async () => rows }),
  );
  expect(client.getQueryData<any>(['tasks', 'g1'])[0].status).toBe('pending');
  client.clear();
});
