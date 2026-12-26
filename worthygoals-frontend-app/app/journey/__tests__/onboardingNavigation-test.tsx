/**
 * Nothing from onboarding may stay under today. dismissAll() only popped the
 * journey's own nested stack, so a swipe back from today reopened the profile
 * form, and asserting that it was called hid that. The router, the profile
 * form, the journey screens and the root layout's settings are real here.
 */
import React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { router, Stack, Tabs } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';

import JourneyLayout from '../_layout';
import Intro from '../1-intro-screen';
import ToneTest from '../2-tone-test-screen';
import YourTeam from '../3-your-team-screen';
import Confirm from '../4-confirm-screen';
import * as RootLayout from '../../_layout';
import RegisterProfile from '../../profile/register-profile-screen';

let mockGoals: unknown[] = [];
let mockProfile: { id: number; personalityId?: string } = { id: 1 };

jest.mock('@/services/UserService', () => ({
  __esModule: true,
  default: { createProfile: jest.fn(async () => mockProfile) },
}));
jest.mock('@/services/onboarding.service', () => ({
  __esModule: true,
  default: { save: jest.fn().mockResolvedValue(undefined) },
}));
// expo-router's testing library swaps in the Reanimated mock, which lacks it.
jest.mock('@/hooks/useMotion', () => ({
  useSlide: () => (animation: string) => animation,
  useReducedMotion: () => false,
}));
jest.mock('@/services/observability', () => ({
  track: jest.fn(),
  initSentry: jest.fn(),
  SentryWrap: (root: unknown) => root,
}));
jest.mock('@/helpers/LocationUtil', () => ({
  getUserLocationAsync: jest.fn().mockResolvedValue(null),
}));
jest.mock('@react-native-community/datetimepicker', () => 'DateTimePicker');
jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock('@/hooks/useGoals', () => ({
  useGoals: () => ({ goals: mockGoals, loading: false }),
}));
jest.mock('@/hooks', () => ({
  useAuth: () => ({ userProfile: { email: 'a@example.com' }, setUserProfile: jest.fn() }),
  useLoader: () => ({ isLoading: false, setLoading: jest.fn() }),
  useToast: () => ({ showErrorMessage: jest.fn(), showInfoMessage: jest.fn() }),
}));

const page = (name: string) => () => <Text>{name}</Text>;
const nested = () => <Stack />;

/** A cold launch, as far as the first screen login() opens. */
const launch = async (first: string) => {
  const app = renderRouter(
    {
      _layout: { ...RootLayout, default: nested },
      index: page('entry'),
      'auth/_layout': nested,
      'auth/login': page('login'),
      '(tabs)/_layout': () => (
        <Tabs>
          <Tabs.Screen name="home-screen" />
          <Tabs.Screen name="me-screen" />
        </Tabs>
      ),
      '(tabs)/home-screen': page('today'),
      '(tabs)/me-screen': page('me'),
      'profile/register-profile-screen': RegisterProfile,
      'journey/_layout': JourneyLayout,
      'journey/1-intro-screen': Intro,
      'journey/2-tone-test-screen': ToneTest,
      'journey/3-your-team-screen': YourTeam,
      'journey/4-confirm-screen': Confirm,
      'goal/_layout': nested,
      'goal/goal-create-screen': page('wizard'),
    } as never,
    { initialUrl: '/' },
  );
  await act(async () => router.replace('/auth/login' as never));
  await act(async () => router.replace(first as never));
  /** The root stack, bottom to top. */
  const stack = () => app.getRouterState()!.routes[0].state!.routes.map((r) => r.name);
  return { app, stack };
};

const press = (name: string | RegExp) =>
  act(async () => void fireEvent.press(screen.getByRole('button', { name })));

const submitProfile = async () => {
  fireEvent.changeText(screen.getByLabelText('First name'), 'Ada');
  fireEvent.changeText(screen.getByLabelText('Last name'), 'Byron');
  fireEvent.press(screen.getByText('Female'));
  fireEvent.press(screen.getByRole('button', { name: 'Date of birth' }));
  fireEvent.press(screen.getByText('OK'));
  await press('Continue');
};

const REGISTER = '/profile/register-profile-screen';
const TODAY = '/(tabs)/home-screen';

beforeEach(() => {
  mockGoals = [];
  mockProfile = { id: 1 };
});

describe('a new user', () => {
  const finishJourney = async (last: string) => {
    const run = await launch(REGISTER);
    await submitProfile();
    expect(run.app.getPathname()).toBe('/journey/1-intro-screen');
    expect(run.stack()).toEqual(['journey']);
    await press(/^Skip/);
    await press(/^Start with/);
    await press(last);
    return run;
  };

  it('has only today in the stack after "Later"', async () => {
    const { app, stack } = await finishJourney('Later');
    expect(app.getPathname()).toBe('/home-screen');
    expect(stack()).toEqual(['(tabs)']);
    expect(router.canGoBack()).toBe(false);
  });

  it('has only today under the goal wizard, and Back lands on it', async () => {
    const { app, stack } = await finishJourney("Let's go");
    expect(app.getPathname()).toBe('/goal/goal-create-screen');
    expect(app.getSearchParams()).toEqual({ mentor: 'marcus', onboarding: 'true' });
    expect(stack()).toEqual(['(tabs)', 'goal']);

    await act(async () => router.back());
    expect(app.getPathname()).toBe('/home-screen');
    expect(router.canGoBack()).toBe(false);
  });
});

it('someone re-running onboarding from the me tab lands on today, once', async () => {
  mockGoals = [{ id: '1' }];
  const { app, stack } = await launch(TODAY);
  await act(async () => router.navigate('/(tabs)/me-screen' as never));
  await act(async () => router.push('/journey/1-intro-screen' as never));
  await press(/^Skip/);
  await press(/^Start with/);
  await press("Let's go");
  expect(app.getPathname()).toBe('/home-screen');
  expect(stack()).toEqual(['(tabs)']);
});

it('the profile form sends someone who already has a mentor to today', async () => {
  mockProfile = { id: 1, personalityId: 'lyra' };
  const { app, stack } = await launch(REGISTER);
  await submitProfile();
  expect(app.getPathname()).toBe('/home-screen');
  expect(stack()).toEqual(['(tabs)']);
});

it('the profile form reopened over the tabs does not stack a second copy of them', async () => {
  mockProfile = { id: 1, personalityId: 'lyra' };
  const { app, stack } = await launch(TODAY);
  await act(async () => router.push(REGISTER as never));
  await submitProfile();
  expect(app.getPathname()).toBe('/home-screen');
  expect(stack()).toEqual(['(tabs)']);
});
