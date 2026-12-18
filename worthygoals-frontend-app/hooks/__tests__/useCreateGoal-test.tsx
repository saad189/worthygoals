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

it('records goal_signed with has_stake/has_deadline only', async () => {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useCreateGoal(), { wrapper });

  await act(() =>
    result.current.createGoal({ title: 'Run a 5k', deadline: '2027-06-14', mentorId: MENTOR_ID } as never),
  );

  expect(goalsApiService.create).toHaveBeenCalledTimes(1);
  expect(track).toHaveBeenCalledTimes(1);
  expect(track).toHaveBeenCalledWith('goal_signed', { has_stake: false, has_deadline: true });
  client.clear();
});
