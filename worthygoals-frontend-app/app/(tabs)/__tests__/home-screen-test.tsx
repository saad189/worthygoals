/** Dec 26 QA: things the today screen said that weren't so, and an invitation that couldn't be tapped. */
import React from 'react';
import { AppState, RefreshControl, Settings, StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { markTaskStatus } from '@/hooks/useTasks';
import { useTimezoneSync } from '@/hooks/useTimezoneSync';
import DashboardService, { DashboardData } from '@/services/dashboard.service';
import { personaBySlug } from '@/constants/Personalities';
import HomeScreen from '../home-screen';

const mockNavigate = jest.fn();
jest.mock('expo-router', () => ({ router: { navigate: (to: unknown) => mockNavigate(to) } }));
jest.mock('@/services/dashboard.service', () => ({
  __esModule: true,
  default: { getDashboard: jest.fn() },
}));
jest.mock('@/services/api.service', () => ({
  __esModule: true,
  default: { put: () => Promise.reject(new Error('offline')) },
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
/** The tabs refetch the day on the first foreground of a new one. */
const Tabs = () => {
  useTimezoneSync();
  return <HomeScreen />;
};
const show = () =>
  render(
    <QueryClientProvider client={client}>
      <Tabs />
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
  // The card's label replaces what is in it, so it has the second line too.
  expect(screen.getByRole('button', { name: /^Answer for Run, 6:30.*, Run a 5k$/ })).toBeTruthy();
});

it('does not repeat a goal named like its task', async () => {
  const day = dayWith(new Date(2026, 11, 26));
  day.goals[0].title = 'run ';
  day.yesterdaysTasks = [{ id: 't0', title: 'Run', goalId: 'g1', status: 'pending' }];
  getDashboard.mockResolvedValue(day);
  show();
  expect(await screen.findAllByText(/^run\s*$/i)).toHaveLength(2); // today's and yesterday's title
});

it('says only that the day could not load when offline with nothing saved', async () => {
  getDashboard.mockRejectedValue(new Error('offline'));
  show();
  expect(await screen.findByText(/Couldn't load your day/)).toBeTruthy();
  expect(screen.queryByText(/Nothing on today's list/)).toBeNull();
  expect(screen.queryByText('0 of 7')).toBeNull();
});

it('keeps a finished day when the refresh fails', async () => {
  client.setQueryData(['dashboard'], { ...EMPTY_DAY, todayProgress: { completed: 1, total: 1 } });
  getDashboard.mockRejectedValue(new Error('offline'));
  show();
  await waitFor(() => expect(client.getQueryState(['dashboard'])?.status).toBe('error'));
  expect(screen.getByText(/Today's list is done/)).toBeTruthy();
  expect(screen.getByText(/Nothing left for today/)).toBeTruthy();
  expect(screen.queryByText(/Couldn't load your day/)).toBeNull();
});

it("does not pass yesterday's saved day off as today's", async () => {
  const finished = { ...EMPTY_DAY, todayProgress: { completed: 1, total: 1 } };
  client.setQueryData(['dashboard'], finished, { updatedAt: Date.now() - 24 * 60 * 60 * 1000 });
  let fail!: (reason: Error) => void;
  getDashboard.mockImplementation(() => new Promise((_, reject) => (fail = reject)));
  show();
  expect(screen.queryByText(/Today's list is done/)).toBeNull();
  expect(screen.getByText(/Loading your day/)).toBeTruthy();

  await act(async () => fail(new Error('offline')));
  expect(await screen.findByText(/Couldn't load your day/)).toBeTruthy();
  expect(screen.queryByText(/Today's list is done/)).toBeNull();
});

it('asks for the day when opened offline minutes after midnight', async () => {
  jest.useFakeTimers({ now: new Date(2026, 11, 27, 0, 1), advanceTimers: true });
  try {
    // As in the app: what is a few minutes old isn't fetched again.
    client.setDefaultOptions({ queries: { retry: false, gcTime: Infinity, staleTime: 5 * 60_000 } });
    client.setQueryData(['dashboard'], EMPTY_DAY, { updatedAt: Date.now() - 2 * 60_000 });
    getDashboard.mockRejectedValue(new Error('offline'));
    show();
    expect(await screen.findByText(/Couldn't load your day/)).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});

it('names a mentor only once one was chosen', async () => {
  getDashboard.mockResolvedValue(EMPTY_DAY);
  const { rerender } = show();
  await waitFor(() => expect(screen.getByText(/Nothing on today's list/)).toBeTruthy());
  expect(screen.queryByText('MARCUS')).toBeNull();

  mockMentor = personaBySlug('lyra');
  rerender(
    <QueryClientProvider client={client}>
      <Tabs />
    </QueryClientProvider>,
  );
  expect(screen.getByText('LYRA')).toBeTruthy();
  expect(screen.getByText(/A quiet day counts too/)).toBeTruthy();
  // The name is written; the avatar beside it doesn't say it again. The one
  // other "Lyra" is in the row of three listening.
  expect(screen.getAllByLabelText('Lyra')).toHaveLength(1);
});

it('spins for a pull, not for a refetch behind the page', async () => {
  getDashboard.mockResolvedValue(EMPTY_DAY);
  show();
  await screen.findByText(/Nothing on today's list/);
  const control = () => screen.UNSAFE_getByType(RefreshControl).props;

  let done!: (day: DashboardData) => void;
  getDashboard.mockImplementation(() => new Promise((r) => (done = r)));
  await act(async () => void client.invalidateQueries({ queryKey: ['dashboard'] }));
  expect(client.isFetching()).toBe(1);
  expect(control().refreshing).toBe(false);

  await act(async () => void control().onRefresh());
  expect(control().refreshing).toBe(true);
  await act(async () => done(EMPTY_DAY));
  expect(control().refreshing).toBe(false);
});

it('shows the new date as the first foreground of a new day refetches', async () => {
  jest.useFakeTimers({ now: new Date(2026, 11, 26, 22), doNotFake: ['setTimeout', 'setInterval', 'setImmediate'] });
  try {
    client.setQueryData(['dashboard'], EMPTY_DAY); // restored from the phone
    getDashboard.mockResolvedValue(EMPTY_DAY);
    show();
    expect(await screen.findByText(/DEC 26/)).toBeTruthy();
    await waitFor(() => expect(client.isFetching()).toBe(0));

    getDashboard.mockImplementation(() => new Promise(() => {}));
    jest.setSystemTime(new Date(2026, 11, 27, 7));
    act(() => jest.mocked(AppState.addEventListener).mock.calls.forEach(([, onChange]) => onChange('active')));
    expect(await screen.findByText(/DEC 27/)).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});

describe("yesterday's unanswered tasks", () => {
  const yesterdaysTasks = [{ id: 't0', title: 'Run', goalId: 'g1', status: 'pending' }];

  it('opens the answer moment, and stays out of the ring', async () => {
    getDashboard.mockResolvedValue({ ...dayWith(new Date(2026, 11, 26)), yesterdaysTasks });
    show();
    expect(await screen.findByText('YESTERDAY · STILL OPEN')).toBeTruthy();
    expect(screen.getByText('of 1')).toBeTruthy();
    expect(screen.getByText(/One left/)).toBeTruthy();

    // Same title as today's: only the label tells them apart for VoiceOver.
    fireEvent.press(screen.getByRole('button', { name: 'Answer for Run, yesterday, Run a 5k' }));
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: { goalId: 'g1', taskId: 't0' } }),
    );
  });

  it('take no space when there are none', async () => {
    getDashboard.mockResolvedValue({ ...dayWith(new Date(2026, 11, 26)), yesterdaysTasks: [] });
    show();
    await screen.findByText('Run a 5k');
    expect(screen.queryByText(/YESTERDAY/)).toBeNull();
  });
});

// A goal signed on Saturday for Tuesdays and Thursdays read as if it was never saved.
it('does not ask for a goal on a day between two of its days', async () => {
  const { goals } = dayWith(new Date());
  getDashboard.mockResolvedValue({ ...EMPTY_DAY, goals: [{ ...goals[0], todayTaskCount: 0 }] });
  show();
  expect(await screen.findByText('Nothing to do today.')).toBeTruthy();
  expect(screen.queryByText(/Add a goal/)).toBeNull();
});

it('keeps a free day it has when the refresh fails', async () => {
  const { goals } = dayWith(new Date());
  client.setQueryData(['dashboard'], { ...EMPTY_DAY, goals });
  getDashboard.mockRejectedValue(new Error('offline'));
  show();
  await waitFor(() => expect(client.getQueryState(['dashboard'])?.status).toBe('error'));
  expect(screen.getByText('Nothing to do today.')).toBeTruthy();
  expect(screen.queryByText(/Couldn't load your day/)).toBeNull();
});

it("writes a task's time the way the phone does", async () => {
  jest.mocked(Settings.get).mockImplementation((key) => key === 'AppleICUForce24HourTime');
  getDashboard.mockResolvedValue(dayWith(new Date(2026, 11, 26, 18, 30)));
  show();
  expect(await screen.findByText('18:30 · Run a 5k')).toBeTruthy();
  jest.mocked(Settings.get).mockReset();
});

it('reads the week out by day, and says how much of it is done', async () => {
  // A Wednesday.
  jest.useFakeTimers({ now: new Date(2026, 11, 23, 12), advanceTimers: true });
  try {
    getDashboard.mockResolvedValue({
      ...dayWith(new Date(2026, 11, 23)),
      weekCompletions: [2, 0, 0, 0, 0, 0, 0],
    });
    show();
    expect(
      await screen.findByRole('button', { name: 'Open the weekly review, 1 of 7 days done' }),
    ).toBeTruthy();
    ['Monday, done', 'Tuesday, not done', 'Wednesday, today, not done', 'Thursday', 'Sunday'].forEach(
      (label) => expect(screen.getByLabelText(label)).toBeTruthy(),
    );

    // An answer shows before the server has it.
    await act(() => markTaskStatus(client, 't1', 'completed'));
    expect(await screen.findByLabelText('Wednesday, today, done')).toBeTruthy();
    expect(screen.getByText('2 of 7')).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});

it.each([
  ['goggs', "NOTHING ON TODAY'S LIST. REST, OR ADD ONE.", 'JetBrains Mono'],
  ['marcus', "Nothing on today's list. Rest, or choose one thing.", 'Geist'],
])("draws %s's line in his own type", async (slug, line, fontFamily) => {
  mockMentor = personaBySlug(slug);
  getDashboard.mockResolvedValue(EMPTY_DAY);
  show();
  expect(StyleSheet.flatten((await screen.findByText(line)).props.style)).toMatchObject({ fontFamily });
});
