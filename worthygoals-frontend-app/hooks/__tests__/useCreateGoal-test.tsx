/**
 * goal_signed fires from the hook every signing path (goals tab, mentor,
 * onboarding) goes through — with booleans only, never the goal's text.
 */
import React from 'react';
import { act, renderHook } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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

it('refreshes every view a new goal shows up in', async () => {
  expect((await signWith()).sort()).toEqual(['dashboard', 'goals', 'weekly-review']);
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
  expect(invalidate.mock.calls.map(([f]) => f?.queryKey?.[0])).toEqual(['goals', 'dashboard']);
  expect(track).not.toHaveBeenCalled();
  client.clear();
});
