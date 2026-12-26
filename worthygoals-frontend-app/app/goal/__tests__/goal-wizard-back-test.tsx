/** Back and forth between the wizard's steps, on real navigation state: nothing typed goes without a warning. */
import React from 'react';
import { Alert, Text } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { router, Stack } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';

import GoalCreateScreen from '../goal-create-screen';
import GoalProposeScreen from '../goal-propose-screen';

jest.mock('@/hooks/useGoalProposal', () => ({
  useGoalProposal: () => ({ proposal: null, loading: false, error: null, propose: jest.fn() }),
}));
jest.mock('@/services/observability', () => ({ track: jest.fn() }));
jest.mock('@react-native-community/datetimepicker', () => () => null);

const RAW = 'learn to swim';
const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);

const press = (name: string) =>
  act(async () => fireEvent.press(screen.getByRole('button', { name })));
const link = (text: string) => act(async () => fireEvent.press(screen.getByText(text)));

const onStep2 = async () => {
  const app = renderRouter(
    {
      _layout: () => <Stack />,
      'home-screen': () => <Text>home</Text>,
      'goal/_layout': () => <Stack />,
      'goal/goal-create-screen': GoalCreateScreen,
      'goal/goal-propose-screen': GoalProposeScreen,
      'goal/goal-personality-screen': () => <Text>step 3</Text>,
    },
    { initialUrl: '/home-screen' },
  );
  await act(async () => router.push('/goal/goal-create-screen' as never));
  fireEvent.changeText(screen.getByLabelText('Describe your goal'), RAW);
  await link('Skip — fill it in myself');
  expect(app.getPathname()).toBe('/goal/goal-propose-screen');
  return app;
};

beforeEach(() => alert.mockClear());

it('goes back to what was typed on step 1', async () => {
  const app = await onStep2();
  await press('Go back');
  expect(app.getPathname()).toBe('/goal/goal-create-screen');
  expect(screen.getByDisplayValue(RAW)).toBeTruthy();
  expect(alert).not.toHaveBeenCalled();
});

it('asks before what was changed on step 2 goes', async () => {
  const app = await onStep2();
  fireEvent.changeText(screen.getByLabelText('DETAIL'), 'At the pool on Main Street');
  await press('Go back');
  expect(app.getPathname()).toBe('/goal/goal-propose-screen');
  expect(screen.getByDisplayValue('At the pool on Main Street')).toBeTruthy();

  const leave = alert.mock.calls[0][2]?.find((b) => b.text === 'Go back');
  await act(async () => leave?.onPress?.());
  expect(app.getPathname()).toBe('/goal/goal-create-screen');
});

it('does not ask when the goal is signed, or on a way out that is not back', async () => {
  const app = await onStep2();
  fireEvent.changeText(screen.getByLabelText('DETAIL'), 'At the pool');
  await link('Looks right →');
  expect(app.getPathname()).toBe('/goal/goal-personality-screen');
  await act(async () => router.dismissTo('/home-screen' as never));
  expect(app.getPathname()).toBe('/home-screen');
  expect(alert).not.toHaveBeenCalled();
});

it('does not hold up a sign-out', async () => {
  const app = await onStep2();
  fireEvent.changeText(screen.getByLabelText('DETAIL'), 'At the pool');
  await act(async () => router.replace('/home-screen' as never));
  expect(app.getPathname()).toBe('/home-screen');
  expect(alert).not.toHaveBeenCalled();
});
