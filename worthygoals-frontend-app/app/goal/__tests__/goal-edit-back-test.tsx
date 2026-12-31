/** The ways out of goal edit, on real navigation state: only a way back with changes asks. */
import React from 'react';
import { Alert, Text } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { router, Stack } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';
import { ScreenStackItem } from 'react-native-screens';

import { goalsApiService } from '@/services/goals.service';
import GoalEditScreen from '../goal-edit-screen';

const GOAL = { id: 'g1', title: 'Run a 5k', costText: 'sore legs', stakeAmount: 1250.5, mentorId: 1 };
let mockGoals: Array<Record<string, unknown>> = [];
jest.mock('@/hooks/useGoals', () => ({ useGoals: () => ({ goals: mockGoals }) }));
jest.mock('@/hooks/useMentors', () => ({
  useMentors: () => ({
    mentors: [
      { id: 1, slug: 'marcus' },
      { id: 2, slug: 'lyra' },
    ],
    resolveMentorId: async () => 2,
  }),
}));
const mockTask = { id: 't1', title: 'Stretch', repeatFrequency: 'daily', status: 'pending' };
jest.mock('@/hooks/useTasks', () => ({ useTasks: () => ({ tasks: [mockTask] }) }));
jest.mock('@/services/goals.service', () => ({
  goalsApiService: { update: jest.fn(), remove: jest.fn() },
}));
jest.mock('@/services/tasks.service', () => ({ tasksService: {} }));
jest.mock('@/core/queryClient', () => ({
  queryClient: { invalidateQueries: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('@react-native-community/datetimepicker', () => () => null);
const mockToast = jest.fn();
jest.mock('@/hooks/useToastNotification', () => ({
  useToast: () => ({ showErrorMessage: mockToast }),
}));

const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
const answer = (text: string) =>
  act(async () => alert.mock.calls[0][2]?.find((b) => b.text === text)?.onPress?.());

const press = (name: string) =>
  act(async () => fireEvent.press(screen.getByRole('button', { name })));
const type = (label: string | RegExp, text: string) =>
  fireEvent.changeText(screen.getByLabelText(label), text);

const onEdit = async (query = 'kind=goal&id=g1') => {
  const app = renderRouter(
    {
      _layout: () => <Stack />,
      'goal-list-screen': () => <Text>goals</Text>,
      'goal/_layout': () => <Stack />,
      'goal/goal-edit-screen': GoalEditScreen,
    },
    { initialUrl: '/goal-list-screen' },
  );
  await act(async () => router.push(`/goal/goal-edit-screen?${query}` as never));
  expect(app.getPathname()).toBe('/goal/goal-edit-screen');
  return app;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockGoals = [GOAL];
});

const CHANGES: Array<[string, () => unknown, () => unknown]> = [
  ['a text', () => type('COST · WHAT IT TAKES', 'early nights'), () => type('COST · WHAT IT TAKES', 'sore legs')],
  ['a text that was empty', () => type('Detail', 'by June'), () => type('Detail', '')],
  ['the stake', () => type(/^Amount/, '80'), () => type(/^Amount/, '1250.50')],
  [
    'the stake switched off',
    () => fireEvent.press(screen.getByRole('switch')),
    () => fireEvent.press(screen.getByRole('switch')),
  ],
  ['the mentor', () => press('Lyra, the steady one'), () => press('Marcus, the lieutenant')],
];

it.each(CHANGES)('asks before %s goes, and leaves when told to', async (_what, change) => {
  const app = await onEdit();
  await change();
  await act(async () => router.back()); // BACK, and what Android's button does
  expect(app.getPathname()).toBe('/goal/goal-edit-screen');
  expect(alert.mock.calls[0].slice(0, 2)).toEqual([
    'Go back?',
    'What you changed on this page will be lost.',
  ]);
  await answer('Go back');
  expect(app.getPathname()).toBe('/goal-list-screen');
});

it.each(CHANGES)('does not ask when %s was changed and changed back', async (_what, change, undo) => {
  const app = await onEdit();
  await change();
  await undo();
  await press('Go back');
  expect(app.getPathname()).toBe('/goal-list-screen');
  expect(alert).not.toHaveBeenCalled();
});

it('holds the edge swipe too, while there is something to lose', async () => {
  await onEdit();
  const held = () =>
    screen.UNSAFE_getAllByType(ScreenStackItem).some((page) => page.props.preventNativeDismiss);
  expect(held()).toBe(false);
  type('Detail', 'by June');
  expect(held()).toBe(true);
});

it('asks before a new task goes', async () => {
  const app = await onEdit('kind=task&goalId=g1');
  type('The task', 'Stretch');
  await press('Go back');
  expect(app.getPathname()).toBe('/goal/goal-edit-screen');
  expect(alert).toHaveBeenCalledTimes(1);
});

it('asks before another way to repeat goes, not when it is as it was', async () => {
  const app = await onEdit('kind=task&id=t1&goalId=g1');
  await press('Monthly');
  await press('Go back');
  expect(alert).toHaveBeenCalledTimes(1);
  await press('Daily');
  await press('Go back');
  expect(alert).toHaveBeenCalledTimes(1);
  expect(app.getPathname()).toBe('/goal-list-screen');
});

it('leaves by itself after Save, but asks again when that failed', async () => {
  jest.mocked(goalsApiService.update).mockRejectedValueOnce(new Error('No connection'));
  const app = await onEdit();
  type('Detail', 'by June');
  await press('Save');
  expect(screen.getByText('No connection')).toBeTruthy();
  await press('Go back');
  expect(alert).toHaveBeenCalledTimes(1);

  await press('Save');
  expect(app.getPathname()).toBe('/goal-list-screen');
  expect(alert).toHaveBeenCalledTimes(1);
});

it('does not close another page when a slow save ends after the swipe back', async () => {
  let saved = () => {};
  jest.mocked(goalsApiService.update).mockReturnValueOnce(
    new Promise<never>((resolve) => (saved = () => resolve(undefined as never))),
  );
  const app = await onEdit();
  type('Detail', 'by June');
  // Not press(): act would wait for the save itself.
  await act(async () => void fireEvent.press(screen.getByRole('button', { name: 'Save' })));
  await act(async () => router.back());
  expect(app.getPathname()).toBe('/goal-list-screen');

  await act(async () => router.push('/goal/goal-edit-screen?kind=goal&id=g1' as never));
  type('Detail', 'by July');
  await act(async () => saved());
  expect(app.getPathname()).toBe('/goal/goal-edit-screen');
  expect(alert).not.toHaveBeenCalled();
});

it('says so on the page they are on now when a slow save fails', async () => {
  let fail = () => {};
  jest.mocked(goalsApiService.update).mockReturnValueOnce(
    new Promise<never>((_, reject) => (fail = () => reject({ response: { status: 500 } }))),
  );
  await onEdit();
  type('Detail', 'by June');
  await act(async () => void fireEvent.press(screen.getByRole('button', { name: 'Save' })));
  await act(async () => router.back());
  await act(async () => fail());
  expect(mockToast).toHaveBeenCalledWith("Couldn't save your goal. Try again.");
});

it('leaves by itself after Delete', async () => {
  const app = await onEdit();
  type('Detail', 'by June');
  await press('Delete this goal');
  await answer('Delete');
  expect(app.getPathname()).toBe('/goal-list-screen');
  expect(alert).toHaveBeenCalledTimes(1); // "Delete this goal?", and no other
});

it('does not ask when the goal has gone', async () => {
  const app = await onEdit();
  type('Detail', 'by June');
  mockGoals = [];
  type('Detail', 'by July'); // renders again
  expect(screen.getByText('Not found.')).toBeTruthy();
  await press('Go back');
  expect(app.getPathname()).toBe('/goal-list-screen');
  expect(alert).not.toHaveBeenCalled();
});

it('does not hold up a sign-out', async () => {
  const app = await onEdit();
  type('Detail', 'by June');
  await act(async () => router.replace('/goal-list-screen' as never));
  expect(app.getPathname()).toBe('/goal-list-screen');
  expect(alert).not.toHaveBeenCalled();
});
