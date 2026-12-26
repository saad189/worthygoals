/** The today screen's ways out, on real navigation state: one tap or two, one screen, and Back returns. */
import React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { router, Stack } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';

import DashboardService from '@/services/dashboard.service';
import HomeScreen from '../home-screen';
import ReviewScreen from '../../review/review-screen';

jest.mock('@/services/dashboard.service', () => ({
  __esModule: true,
  default: { getDashboard: jest.fn() },
}));
jest.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ user: null, mentor: null }) }));
jest.mock('@/hooks/useWeeklyReview', () => ({
  useWeeklyReview: () => ({ review: null, loading: false, refreshing: false, error: null, refetch: jest.fn() }),
}));

const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
const nested = () => <Stack />;

const open = async () => {
  jest.mocked(DashboardService.getDashboard).mockResolvedValue({
    todaysTasks: [],
    weekCompletions: [0, 0, 0, 0, 0, 0, 0],
    goals: [],
    todayProgress: { completed: 0, total: 0 },
  });
  const app = renderRouter(
    {
      _layout: () => (
        <QueryClientProvider client={client}>
          <Stack />
        </QueryClientProvider>
      ),
      '(tabs)/_layout': nested,
      '(tabs)/home-screen': HomeScreen,
      'goal/_layout': nested,
      'goal/goal-create-screen': () => <Text>wizard</Text>,
      'review/_layout': nested,
      'review/review-screen': ReviewScreen,
    },
    { initialUrl: '/home-screen' },
  );
  await screen.findByText(/Add a goal to fill the day/);
  return app;
};

afterEach(() => client.clear());

it('opens one wizard from an empty day, even on a double tap', async () => {
  const app = await open();
  const card = screen.getByRole('button', { name: /Add a goal to fill the day/ });
  await act(async () => {
    fireEvent.press(card);
    fireEvent.press(card);
  });
  expect(app.getPathname()).toBe('/goal/goal-create-screen');
  await act(async () => router.back());
  expect(app.getPathname()).toBe('/home-screen');
});

it('comes back from the weekly review', async () => {
  const app = await open();
  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Open the weekly review' })));
  expect(app.getPathname()).toBe('/review/review-screen');
  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Go back' })));
  expect(app.getPathname()).toBe('/home-screen');
});
