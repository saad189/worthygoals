/**
 * Offline, a task on today opened a goal page that said "Failed to load tasks":
 * the goal's own list was only fetched when somebody opened that goal.
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider, dehydrate } from '@tanstack/react-query';

import { persistOptions } from '@/core/queryClient';
import DashboardService from '@/services/dashboard.service';
import { goalsApiService } from '@/services/goals.service';
import mentorService from '@/services/mentor.service';
import { tasksService } from '@/services/tasks.service';
import userService from '@/services/UserService';
import GoalListScreen from '../goal-list-screen';
import HomeScreen from '../home-screen';

let mockParams: { goalId?: string; taskId?: string } = {};
jest.mock('expo-router', () => ({
  router: { setParams: jest.fn(), navigate: jest.fn() },
  useLocalSearchParams: () => mockParams,
  useNavigation: () => ({ navigate: jest.fn(), isFocused: () => true }),
}));
jest.mock('@/services/dashboard.service', () => ({
  __esModule: true,
  default: { getDashboard: jest.fn() },
}));
jest.mock('@/services/goals.service', () => ({ goalsApiService: { list: jest.fn() } }));
jest.mock('@/services/mentor.service', () => ({
  __esModule: true,
  default: { getMentorList: jest.fn() },
}));
jest.mock('@/services/tasks.service', () => ({ tasksService: { list: jest.fn() } }));
jest.mock('@/services/UserService', () => ({ __esModule: true, default: { getProfile: jest.fn() } }));
jest.mock('@/hooks/useToastNotification', () => ({
  useToast: () => ({ showInfoMessage: jest.fn(), showErrorMessage: jest.fn() }),
}));
// A native Modal renders nothing under jest; this marks "the answer moment is open".
jest.mock('@/components/DidYouDoIt', () => {
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: (p: { visible: boolean; taskTitle?: string }) =>
      p.visible ? <Text>{`Did you do it: ${p.taskTitle}`}</Text> : null,
  };
});

const task = (id: string, goalId: string) => ({ id, goalId, title: `Task ${id}`, status: 'pending' });
const LISTS: Record<string, unknown[]> = {
  g1: [task('t1', 'g1')],
  g2: [task('t2', 'g2')],
  g3: [],
};
const requests = [
  DashboardService.getDashboard,
  goalsApiService.list,
  mentorService.getMentorList,
  tasksService.list,
  userService.getProfile,
];

let client: QueryClient;
const show = (page: React.ReactElement) =>
  render(<QueryClientProvider client={client}>{page}</QueryClientProvider>);
const listed = () => jest.mocked(tasksService.list).mock.calls.map(([goalId]) => goalId).sort();

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  // As in the app, but for the retries and the timers.
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: 5 * 60_000 } },
  });
  jest.mocked(DashboardService.getDashboard).mockResolvedValue({
    todaysTasks: [task('t1', 'g1'), { ...task('t3', 'g3'), status: 'completed' }],
    yesterdaysTasks: [task('t2', 'g2')],
    weekCompletions: [0, 0, 0, 0, 0, 0, 0],
    goals: [],
    todayProgress: { completed: 1, total: 2 },
  });
  jest.mocked(goalsApiService.list).mockResolvedValue(
    ['g1', 'g2', 'g3'].map((id) => ({ id, title: `Goal ${id}`, status: 'active', createdAt: '2026-12-01' })) as never,
  );
  jest.mocked(mentorService.getMentorList).mockResolvedValue([]);
  jest.mocked(userService.getProfile).mockResolvedValue(null);
  jest.mocked(tasksService.list).mockImplementation(async (goalId) => LISTS[goalId] as never);
});
afterEach(() => client.clear());

const todayThenOffline = async () => {
  const today = show(<HomeScreen />);
  await screen.findByRole('button', { name: 'Answer for Task t1' });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  today.unmount();
  requests.forEach((r) => (r as jest.Mock).mockRejectedValue(new Error('offline')));
};

it.each([
  ['up next', 'g1', 't1'],
  ["yesterday's", 'g2', 't2'],
])('opens a task from %s with the network gone', async (_label, goalId, taskId) => {
  await todayThenOffline();
  mockParams = { goalId, taskId };
  show(<GoalListScreen />);
  expect(await screen.findByText(`Did you do it: Task ${taskId}`)).toBeTruthy();
  expect(screen.queryByText('Failed to load tasks')).toBeNull();
});

it('keeps the lists on the phone, for goals with an open task only', async () => {
  await todayThenOffline();
  expect(listed()).toEqual(['g1', 'g2']);
  const kept = dehydrate(client, persistOptions.dehydrateOptions).queries.map((q) => q.queryKey);
  expect(kept).toEqual(expect.arrayContaining([['tasks', 'g1'], ['tasks', 'g2']]));
});

// Its goals were asked for with the next person's session.
it('asks for nothing when the day lands after a sign-out', async () => {
  const day = await DashboardService.getDashboard();
  let land = (_day: typeof day) => {};
  jest.mocked(DashboardService.getDashboard).mockReturnValue(new Promise((r) => (land = r)));
  const today = show(<HomeScreen />);
  await waitFor(() => expect(DashboardService.getDashboard).toHaveBeenCalledTimes(2));
  client.clear();
  today.unmount();
  land(day);
  await new Promise(setImmediate);
  expect(listed()).toEqual([]);
});

it('asks again for a list only when it is old or lacks the task', async () => {
  client.setQueryData(['tasks', 'g1'], LISTS.g1);
  client.setQueryData(['tasks', 'g2'], [task('older', 'g2')]);
  await todayThenOffline();
  expect(listed()).toEqual(['g2']);
});
