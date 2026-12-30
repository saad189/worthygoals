/**
 * goal_signed fires from the hook every signing path (goals tab, mentor,
 * onboarding) goes through — with booleans only, never the goal's text.
 */
import React from 'react';
import { act, renderHook } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { UNANSWERED_GOAL } from '@/constants/Storage';
import Storage from '@/helpers/StorageUtilAsync';
import { useCreateGoal } from '@/hooks/useCreateGoal';
import { goalsApiService } from '@/services/goals.service';
import { track } from '@/services/observability';

jest.mock('@/services/observability', () => ({ track: jest.fn() }));
jest.mock('@/services/goals.service', () => ({
  goalsApiService: { create: jest.fn().mockResolvedValue({ id: 1 }) },
}));

const MENTOR_ID = 7;

const signWith = async (opts?: { onboarding?: boolean }) => {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  const { result } = renderHook(() => useCreateGoal(opts), { wrapper });

  await act(() =>
    result.current.createGoal({ title: 'Run a 5k', deadline: '2027-06-14', mentorId: MENTOR_ID } as never),
  );
  client.clear();
  return invalidate.mock.calls.map(([f]) => f?.queryKey?.[0]);
};

beforeEach(() => jest.clearAllMocks());

it('records goal_signed with booleans only, onboarding false by default', async () => {
  await signWith();

  expect(goalsApiService.create).toHaveBeenCalledTimes(1);
  expect(track).toHaveBeenCalledTimes(1);
  expect(track).toHaveBeenCalledWith('goal_signed', {
    has_stake: false,
    has_deadline: true,
    onboarding: false,
  });
});

it('flags the goal signed at the end of onboarding', async () => {
  await signWith({ onboarding: true });

  expect(track).toHaveBeenCalledWith('goal_signed', expect.objectContaining({ onboarding: true }));
});

// Replaced, a goal keeps its task's id: the old one stayed on its page for five
// minutes, and answering it marked the new one's day done.
it('refreshes every view a new goal shows up in', async () => {
  expect((await signWith()).sort()).toEqual(['dashboard', 'goals', 'tasks', 'weekly-review']);
});

// It may have been saved all the same, and the lists show it if it was.
it('refreshes the lists after a try that failed, and records nothing', async () => {
  (goalsApiService.create as jest.Mock).mockRejectedValueOnce(new Error('timeout'));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  const { result } = renderHook(() => useCreateGoal(), { wrapper });

  await act(() =>
    expect(result.current.createGoal({ title: 'Run a 5k' })).rejects.toThrow('timeout'),
  );
  expect(invalidate.mock.calls.map(([f]) => f?.queryKey?.[0])).toEqual([
    'goals',
    'tasks', // replaced behind the time-out, it keeps its task's id
    'dashboard',
    'weekly-review',
  ]);
  expect(track).not.toHaveBeenCalled();
  client.clear();
});

describe('a signing without an answer', () => {
  const create = goalsApiService.create as jest.Mock;
  const remembered = () => Storage.getItem(UNANSWERED_GOAL);
  const sign = async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useCreateGoal(), { wrapper });
    await act(() => result.current.createGoal({ id: 'goal-1', title: 'Run a 5k' }).catch(() => undefined));
    client.clear();
  };
  beforeEach(() => AsyncStorage.clear());

  // The app can be killed at any moment of the request.
  it('is remembered before the request goes out, and forgotten once confirmed', async () => {
    let during: unknown;
    create.mockImplementationOnce(async () => {
      during = await remembered();
      return { id: 'goal-1' };
    });
    await sign();
    expect(during).toBe('goal-1');
    expect(await remembered()).toBeNull();
  });

  // A page opened over the wizard can start another one meanwhile.
  it('is still remembered when an earlier one is confirmed', async () => {
    create.mockImplementationOnce(async () => {
      await Storage.setItem(UNANSWERED_GOAL, 'goal-2');
      return { id: 'goal-1' };
    });
    await sign();
    expect(await remembered()).toBe('goal-2');
  });

  it('is remembered for a day', async () => {
    create.mockRejectedValueOnce(new Error('timeout'));
    await sign();
    expect(await remembered()).toBe('goal-1');

    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 24 * 60 * 60 * 1000 + 1);
    expect(await remembered()).toBeNull();
    now.mockRestore();
  });

  it.each(['setItem', 'getItem', 'removeItem'] as const)('does not need %s to work', async (call) => {
    const broken = AsyncStorage[call] as jest.Mock;
    broken.mockClear();
    broken.mockImplementationOnce(() => Promise.reject(new Error('disk full')));
    await sign();
    expect(broken).toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith('goal_signed', expect.anything());
  });
});
