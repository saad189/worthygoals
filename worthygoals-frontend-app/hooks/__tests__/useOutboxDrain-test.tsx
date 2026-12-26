/**
 * What was answered offline must show up once it syncs. The weekly review and
 * the profile (a queued onboarding choice) stayed stale after a drain.
 */
import React from 'react';
import { renderHook, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { drainOutbox } from '@/helpers/taskOutbox';
import { useOutboxDrain } from '../useOutboxDrain';

jest.mock('@/helpers/taskOutbox', () => ({ drainOutbox: jest.fn() }));

const refreshedAfterDraining = async (synced: number) => {
  (drainOutbox as jest.Mock).mockClear().mockResolvedValue(synced);
  const client = new QueryClient();
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  renderHook(() => useOutboxDrain(), { wrapper });
  await waitFor(() => expect(drainOutbox).toHaveBeenCalled());
  await Promise.resolve();
  client.clear(); // its gc timers would keep jest alive
  return invalidate.mock.calls.map(([f]) => f?.queryKey?.[0]).sort();
};

it('refreshes every view a synced entry changes', async () => {
  expect(await refreshedAfterDraining(1)).toEqual([
    'board',
    'dashboard',
    'goals',
    'profile',
    'tasks',
    'weekly-review',
  ]);
});

it('refreshes nothing when nothing synced', async () => {
  expect(await refreshedAfterDraining(0)).toEqual([]);
});
