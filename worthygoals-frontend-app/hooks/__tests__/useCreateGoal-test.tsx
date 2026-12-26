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
  goalsApiService: { create: jest.fn().mockResolvedValue({ id: 1 }), list: jest.fn() },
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

// The server had saved it before the request timed out: a second tap made two.
it.each([
  ['is there', { id: 'new' }, 1],
  ['is not there', { id: 'new', mentorId: 8 }, 2],
  ['is an older one', { id: 'old' }, 2],
])('looks before signing it again: it %s', async (_what, found, tries) => {
  const goal = { title: 'Run a 5k', description: null, mentorId: MENTOR_ID };
  (goalsApiService.create as jest.Mock).mockRejectedValueOnce(new Error('timeout'));
  (goalsApiService.list as jest.Mock).mockResolvedValue([{ ...goal, ...found }]);
  const client = new QueryClient();
  client.setQueryData(['goals'], [{ ...goal, id: 'old' }]);
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useCreateGoal(), { wrapper });
  const sign = () => result.current.createGoal({ title: 'Run a 5k', mentorId: MENTOR_ID } as never);

  await act(() => expect(sign()).rejects.toThrow('timeout'));
  expect(goalsApiService.list).not.toHaveBeenCalled();
  await act(() => sign());
  expect(goalsApiService.create).toHaveBeenCalledTimes(tries);
  expect(track).toHaveBeenCalledTimes(1);
  client.clear();
});
