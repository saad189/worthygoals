/** Dec 26 QA: things the today screen said that weren't so, and an invitation that couldn't be tapped. */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import DashboardService, { DashboardData } from '@/services/dashboard.service';
import { personaBySlug } from '@/constants/Personalities';
import HomeScreen from '../home-screen';

jest.mock('expo-router', () => ({ router: {} }));
jest.mock('@/services/dashboard.service', () => ({
  __esModule: true,
  default: { getDashboard: jest.fn() },
}));
let mockMentor: ReturnType<typeof personaBySlug> | null = null;
jest.mock('@/hooks/useProfile', () => ({
  useProfile: () => ({ user: null, mentor: mockMentor, mentorSlug: mockMentor?.slug ?? null }),
}));

const EMPTY_DAY: DashboardData = {
  todaysTasks: [],
  weekCompletions: [0, 0, 0, 0, 0, 0, 0],
  goals: [],
  todayProgress: { completed: 0, total: 0 },
};
const dayWith = (dueDate: Date): DashboardData => ({
  ...EMPTY_DAY,
  goals: [
    {
      id: 'g1',
      title: 'Run a 5k',
      category: 'power',
      currentStreak: 0,
      longestStreak: 0,
      todayTaskCount: 1,
      completedTodayCount: 0,
    },
  ],
  todaysTasks: [
    { id: 't1', title: 'Run', goalId: 'g1', status: 'pending', dueDate: dueDate.toISOString() },
  ],
  todayProgress: { completed: 0, total: 1 },
});

const getDashboard = jest.mocked(DashboardService.getDashboard);
let client: QueryClient;
const show = () =>
  render(
    <QueryClientProvider client={client}>
      <HomeScreen />
    </QueryClientProvider>,
  );

beforeEach(() => {
  jest.clearAllMocks();
  mockMentor = null;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});
afterEach(() => client.clear());

it('gives no time for a task that only has a day', async () => {
  getDashboard.mockResolvedValue(dayWith(new Date(2026, 11, 26)));
  show();
  expect(await screen.findByText('Run a 5k')).toBeTruthy(); // not "12:00 AM · Run a 5k"
});

it('keeps the time of a task that has one', async () => {
  getDashboard.mockResolvedValue(dayWith(new Date(2026, 11, 26, 18, 30)));
  show();
  expect(await screen.findByText(/6:30.*Run a 5k/)).toBeTruthy();
});

it('says only that the day could not load when offline with nothing saved', async () => {
  getDashboard.mockRejectedValue(new Error('offline'));
  show();
  expect(await screen.findByText(/Couldn't load your day/)).toBeTruthy();
  expect(screen.queryByText(/Nothing on the list/)).toBeNull();
  expect(screen.queryByText('0 of 7')).toBeNull();
});

it('keeps a finished day when the refresh fails', async () => {
  client.setQueryData(['dashboard'], { ...EMPTY_DAY, todayProgress: { completed: 1, total: 1 } }, { updatedAt: 1 });
  getDashboard.mockRejectedValue(new Error('offline'));
  show();
  await waitFor(() => expect(client.getQueryState(['dashboard'])?.status).toBe('error'));
  expect(screen.getByText(/All clear/)).toBeTruthy();
  expect(screen.getByText(/Everything done/)).toBeTruthy();
  expect(screen.queryByText(/Couldn't load your day/)).toBeNull();
});

it('names a mentor only once one was chosen', async () => {
  getDashboard.mockResolvedValue(EMPTY_DAY);
  const { rerender } = show();
  await waitFor(() => expect(screen.getByText(/Nothing on the list/)).toBeTruthy());
  expect(screen.queryByText('MARCUS')).toBeNull();

  mockMentor = personaBySlug('lyra');
  rerender(
    <QueryClientProvider client={client}>
      <HomeScreen />
    </QueryClientProvider>,
  );
  expect(screen.getByText('LYRA')).toBeTruthy();
  // The name is written; the avatar beside it doesn't say it again. The one
  // other "Lyra" is in the row of three listening.
  expect(screen.getAllByLabelText('Lyra')).toHaveLength(1);
});
