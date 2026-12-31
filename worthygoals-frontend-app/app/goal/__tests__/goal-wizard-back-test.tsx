/** Back and forth between the wizard's steps, on real navigation state: nothing typed goes without a warning. */
import React from 'react';
import { Alert, Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { AxiosError, type AxiosResponse } from 'axios';
import { router, Stack } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';
import { ScreenStackItem } from 'react-native-screens';

import { UNANSWERED_GOAL } from '@/constants/Storage';
import { drainOutbox, enqueueComplete, queuedAnswers } from '@/helpers/taskOutbox';
import { track } from '@/services/observability';
import GoalCreateScreen from '../goal-create-screen';
import GoalPersonalityScreen from '../goal-personality-screen';
import GoalProposeScreen from '../goal-propose-screen';

let mockProposal: Record<string, unknown> | null = null;
jest.mock('@/hooks/useGoalProposal', () => ({
  useGoalProposal: () => ({ proposal: mockProposal, loading: false, error: null, propose: jest.fn() }),
}));
jest.mock('@/hooks/useToastNotification', () => ({ useToast: () => ({ showInfoMessage: jest.fn() }) }));
jest.mock('@/services/observability', () => ({ track: jest.fn() }));
jest.mock('@react-native-community/datetimepicker', () => () => null);
jest.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ mentorSlug: null, mentor: null }) }));
jest.mock('@/hooks/useCheckInHour', () => ({ useCheckInHour: () => ({ hour: null }) }));
const mockMentorId = jest.fn(async () => 7);
jest.mock('@/hooks/useMentors', () => ({ useMentors: () => ({ resolveMentorId: () => mockMentorId() }) }));
// useCreateGoal is real: it remembers a signing that got no answer.
const mockCreateGoal = jest.fn();
const mockListGoals = jest.fn();
jest.mock('@/services/goals.service', () => ({
  goalsApiService: {
    create: (goal: unknown) => mockCreateGoal(goal),
    list: () => mockListGoals(),
  },
}));
const mockComplete = jest.fn();
const mockListTasks = jest.fn();
jest.mock('@/services/tasks.service', () => ({
  tasksService: {
    complete: (id: string) => mockComplete(id),
    list: (goalId: string) => mockListTasks(goalId),
  },
}));

const RAW = 'learn to swim';
const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);

const press = (name: string) =>
  act(async () => fireEvent.press(screen.getByRole('button', { name })));
const link = (text: string) => act(async () => void fireEvent.press(screen.getByText(text)));

const client = new QueryClient({ defaultOptions: { mutations: { gcTime: Infinity } } });
const onStep2 = async (query = '', by = 'Skip — fill it in myself') => {
  const app = renderRouter(
    {
      _layout: () => (
        <QueryClientProvider client={client}>
          <Stack />
        </QueryClientProvider>
      ),
      'home-screen': () => <Text>home</Text>,
      '(tabs)/home-screen': () => <Text>today</Text>,
      '(tabs)/goal-list-screen': () => <Text>goals</Text>,
      'goal/_layout': () => <Stack />,
      'goal/goal-create-screen': GoalCreateScreen,
      'goal/goal-propose-screen': GoalProposeScreen,
      'goal/goal-personality-screen': GoalPersonalityScreen,
    },
    { initialUrl: '/home-screen' },
  );
  await act(async () => router.push(`/goal/goal-create-screen${query}` as never));
  fireEvent.changeText(screen.getByLabelText('Describe your goal'), RAW);
  await link(by);
  expect(app.getPathname()).toBe('/goal/goal-propose-screen');
  return app;
};

// Whether the edge swipe is on for each open page, in both stacks.
const swipes = () =>
  screen.UNSAFE_getAllByType(ScreenStackItem).map((page) => page.props.gestureEnabled !== false);

beforeEach(async () => {
  alert.mockClear();
  mockCreateGoal.mockReset();
  mockListGoals.mockReset();
  mockComplete.mockReset();
  mockListTasks.mockReset().mockResolvedValue([{ id: 't1' }]);
  await AsyncStorage.clear();
});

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

// Onboarding has the same three steps, with today to land on.
it.each([
  ['', '/goal-list-screen'],
  ['?onboarding=true', '/home-screen'],
])('goes back from step 3 to all that was typed, but not while signing %s', async (query, landing) => {
  const app = await onStep2(query);
  fireEvent.changeText(screen.getByLabelText('DETAIL'), 'At the pool');
  await link('Looks right →');
  await press('Go back');
  expect(app.getPathname()).toBe('/goal/goal-propose-screen');
  expect(screen.getByDisplayValue('At the pool')).toBeTruthy();
  expect(screen.getByDisplayValue(RAW)).toBeTruthy();

  await link('Looks right →');
  expect(swipes()).toEqual([true, true, true, true, true]);
  let signed!: () => void;
  mockCreateGoal.mockReturnValue(new Promise<void>((r) => (signed = r)));
  await link('Sign me up');
  expect(screen.getByRole('button', { name: 'Go back', disabled: true })).toBeTruthy();
  // Off for this page and for the wizard as a whole.
  expect(swipes()).toEqual([true, false, true, true, false]);
  await act(async () => router.back()); // what a swipe or Android's back does
  expect(app.getPathname()).toBe('/goal/goal-personality-screen');

  await act(async () => signed());
  expect(app.getPathname()).toBe(landing);
  expect(alert).not.toHaveBeenCalled();
});

// Signed twice under one id, a goal is one goal. Under the id of a goal that is
// already signed, the next one would replace it.
const signedIds = () => mockCreateGoal.mock.calls.map(([goal]) => goal.id);
const openWizard = async (query: string) => {
  await act(async () => router.navigate(`/goal/goal-create-screen${query}` as never));
  expect(screen.getByLabelText('Describe your goal').props.value).toBe('');
  fireEvent.changeText(screen.getByLabelText('Describe your goal'), 'read more');
  await link('Skip — fill it in myself');
  await link('Looks right →');
};

it.each([
  ['', '/goal-list-screen'],
  ['?onboarding=true', '/home-screen'],
])('keeps one id until the goal is signed, and never uses it again %s', async (query, landing) => {
  const app = await onStep2(query);
  await link('Looks right →');
  mockCreateGoal.mockRejectedValueOnce(new Error('timeout'));
  await link('Sign me up');
  await press('Go back');
  await press('Go back');
  fireEvent.changeText(screen.getByLabelText('Describe your goal'), 'learn to dive');
  await link('Skip — fill it in myself');
  await link('Looks right →');
  await link('Sign me up');
  expect(app.getPathname()).toBe(landing);
  expect(mockCreateGoal.mock.calls[1][0].title).toBe('learn to dive');

  await openWizard(query);
  await link('Sign me up');
  const [first, second, third] = signedIds();
  expect(first).toMatch(/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/);
  expect(second).toBe(first);
  expect(third).not.toBe(first);
});

// The server saved it behind the timeout. Started over, the wizard has a new id.
describe('a goal that timed out, and the wizard started over', () => {
  const TITLE = 'swim';
  const timedOut = async () => {
    const app = await onStep2();
    await link('Looks right →');
    mockCreateGoal.mockRejectedValueOnce(new Error('timeout'));
    await link('Sign me up');
    await startOver();
    alert.mockClear();
    return app;
  };
  const startOver = async () => {
    await act(async () => router.dismissTo('/home-screen' as never));
    await openWizard('');
  };
  const saved = (status = 'active') =>
    mockListGoals.mockResolvedValue([
      { id: 'another-goal', title: 'read', status: 'active' },
      { id: signedIds()[0], title: TITLE, status },
    ]);
  const titles = () => alert.mock.calls.map(([title]) => title);
  const answer = (text: string) =>
    act(async () => alert.mock.calls.at(-1)![2]!.find((b) => b.text === text)!.onPress!());

  it('is replaced when it is the same goal', async () => {
    const app = await timedOut();
    saved();
    await link('Sign me up');
    expect(titles()).toEqual(['Is this the same goal?']);
    expect(alert.mock.calls[0][1]).toContain(`“${TITLE}”`);
    // The server leaves all its tasks alone once one was touched.
    expect(alert.mock.calls[0][1]).toContain('answered or changed a task there, its tasks stay');
    // Nothing is signed until they say which it is.
    expect(mockCreateGoal).toHaveBeenCalledTimes(1);

    await answer('Replace it');
    const [first, second] = signedIds();
    expect(second).toBe(first);
    expect(mockCreateGoal.mock.calls[1][0].title).toBe('read more');
    expect(app.getPathname()).toBe('/goal-list-screen');
    expect(await AsyncStorage.getItem(UNANSWERED_GOAL)).toBeNull();
  });

  // Sent after the goal is replaced, it marked the new goal's day done.
  it.each(['in a new wizard', 'in the same one'])(
    'gets an answer still waiting on the phone before it is replaced, %s',
    async (where) => {
      const order: string[] = [];
      mockComplete.mockImplementation(async (id) => void order.push(id));
      if (where === 'in a new wizard') {
        await timedOut();
      } else {
        await onStep2();
        await link('Looks right →');
        mockCreateGoal.mockRejectedValueOnce(new Error('timeout'));
        await link('Sign me up');
      }
      saved();
      await enqueueComplete('t1', { moodScore: 3 });
      mockCreateGoal.mockImplementation(async () => void order.push('signed'));
      await link('Sign me up');
      if (where === 'in a new wizard') await answer('Replace it');
      expect(order).toEqual(['t1', 'signed']);
      expect(await queuedAnswers()).toEqual([]);
    },
  );

  describe('and signed again with an answer waiting on the phone', () => {
    const again = async () => {
      await timedOut();
      saved();
      await enqueueComplete('t1', { moodScore: 3 });
      await link('Sign me up');
      await answer('Replace it');
    };

    it('is not replaced when that answer cannot be sent', async () => {
      mockComplete.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'));
      await again();
      expect(titles()).toEqual(['Is this the same goal?', 'Could not save']);
      expect(mockCreateGoal).toHaveBeenCalledTimes(1);
      expect(await queuedAnswers()).toHaveLength(1);
    });

    // Each may take a minute, with no way out of the wizard.
    it.each([
      ['is for another goal', () => mockListTasks.mockResolvedValue([{ id: 't2' }])],
      [
        'cannot be for one that was never saved',
        () =>
          mockListTasks.mockRejectedValue(
            new AxiosError('', '', undefined, null, { status: 404 } as AxiosResponse),
          ),
      ],
    ])('does not wait for one that %s', async (_what, arrange) => {
      arrange();
      await again();
      expect(mockComplete).not.toHaveBeenCalled();
      expect(mockCreateGoal).toHaveBeenCalledTimes(2);
    });

    it('gives up on one that hangs, and is replaced once that is through', async () => {
      let arrive = () => {};
      mockComplete.mockReturnValue(new Promise<void>((resolve) => (arrive = resolve)));
      await again();
      await act(async () => void jest.advanceTimersByTime(14_000)); // expo-router fakes them
      expect(screen.getByRole('button', { name: 'Go back', disabled: true })).toBeTruthy();
      expect(titles()).toEqual(['Is this the same goal?']);
      await act(async () => void jest.advanceTimersByTime(1_000));
      expect(titles()).toEqual(['Is this the same goal?', 'Could not save']);
      expect(mockCreateGoal).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Go back', disabled: false })).toBeTruthy();

      await act(async () => arrive());
      await link('Sign me up');
      await waitFor(() => expect(mockCreateGoal).toHaveBeenCalledTimes(2));
      expect(await queuedAnswers()).toEqual([]);
    });

    // On Android the later alert takes the place of the one before it.
    it('says nothing over the help that answer called up', async () => {
      mockComplete.mockResolvedValue({ safetyFlag: true, mentorReaction: 'Call or text 988' });
      await timedOut();
      saved();
      await enqueueComplete('t1', { moodScore: 1 });
      mockCreateGoal.mockRejectedValueOnce(new Error('timeout'));
      await link('Sign me up');
      await answer('Replace it');
      await waitFor(() => expect(mockCreateGoal).toHaveBeenCalledTimes(2));
      expect(titles()).toEqual(['Is this the same goal?', 'You matter more than any goal']);
      expect(screen.getByRole('button', { name: 'Go back', disabled: false })).toBeTruthy();
    });

    it('asks nothing over that help either, until the next tap', async () => {
      mockComplete.mockResolvedValue({ safetyFlag: true, mentorReaction: 'Call or text 988' });
      await timedOut();
      saved();
      await enqueueComplete('t1', { moodScore: 1 });
      // Sent as the app came back to the front, while the goals are fetched.
      mockListGoals.mockImplementationOnce(async () => {
        await drainOutbox();
        return [{ id: signedIds()[0], title: TITLE, status: 'active' }];
      });
      await link('Sign me up');
      expect(titles()).toEqual(['You matter more than any goal']);
      act(() => void jest.advanceTimersByTime(1)); // the help is now a while ago
      await link('Sign me up');
      expect(titles()).toEqual(['You matter more than any goal', 'Is this the same goal?']);
      expect(mockCreateGoal).toHaveBeenCalledTimes(1);
    });
  });

  it('is asked about again after "Not yet", which signs nothing', async () => {
    await timedOut();
    saved();
    await link('Sign me up');
    const later = alert.mock.calls[0][2]!.find((b) => b.text === 'Not yet')!;
    expect(later).toEqual({ text: 'Not yet', style: 'cancel' });
    await link('Sign me up');
    expect(titles()).toEqual(['Is this the same goal?', 'Is this the same goal?']);
    expect(mockCreateGoal).toHaveBeenCalledTimes(1);
  });

  it('stays, next to a different goal, and is never asked about again', async () => {
    await timedOut();
    saved();
    await link('Sign me up');
    mockCreateGoal.mockRejectedValueOnce(new Error('timeout'));
    await answer('Keep both');
    await link('Sign me up');
    const [first, second, third] = signedIds();
    expect(second).not.toBe(first);
    expect(third).toBe(second);

    await startOver();
    await link('Sign me up');
    expect(signedIds()).toHaveLength(4);
    expect(new Set(signedIds()).size).toBe(3);
    expect(titles()).toEqual(['Is this the same goal?', 'Could not save']);
  });

  it.each([
    ['was not saved', () => mockListGoals.mockResolvedValue([])],
    ['has been paused since', () => saved('paused')],
    ['has been let go since', () => saved('archived')],
  ])('is not asked about when it %s', async (_what, arrange) => {
    const app = await timedOut();
    arrange();
    await link('Sign me up');
    expect(mockListGoals).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
    expect(signedIds()[1]).not.toBe(signedIds()[0]);
    expect(app.getPathname()).toBe('/goal-list-screen');
  });

  it('does not stop the next one when the phone cannot say what it remembers', async () => {
    await timedOut();
    (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(new Error('unreadable'));
    await link('Sign me up');
    expect(alert).not.toHaveBeenCalled();
    expect(signedIds()).toHaveLength(2);
  });

  it('is asked about at the next try when the goals could not be fetched', async () => {
    await timedOut();
    mockListGoals.mockRejectedValueOnce(new Error('offline'));
    await link('Sign me up');
    expect(titles()).toEqual(['Could not save']);
    expect(mockCreateGoal).toHaveBeenCalledTimes(1);

    saved();
    await link('Sign me up');
    expect(titles()).toEqual(['Could not save', 'Is this the same goal?']);
  });

  // Android drops an alert raised while the app is away, and closes one when
  // another comes up: nothing is ever pressed.
  it('is asked about again when the question got lost, and leaves the way back open', async () => {
    const app = await timedOut();
    saved();
    await link('Sign me up');
    expect(screen.getByRole('button', { name: 'Go back', disabled: false })).toBeTruthy();
    await link('Sign me up');
    expect(titles()).toEqual(['Is this the same goal?', 'Is this the same goal?']);
    expect(mockCreateGoal).toHaveBeenCalledTimes(1);

    await answer('Replace it');
    expect(signedIds()[1]).toBe(signedIds()[0]);
    expect(app.getPathname()).toBe('/goal-list-screen');
  });

  it('is signed once by an answer, with the buttons off meanwhile', async () => {
    await timedOut();
    saved();
    await link('Sign me up');
    let found!: (id: number) => void;
    mockMentorId.mockReturnValueOnce(new Promise((r) => (found = r)));
    await answer('Replace it');
    expect(screen.getByRole('button', { name: 'Go back', disabled: true })).toBeTruthy();
    await answer('Replace it');
    await act(async () => found(7));
    expect(mockCreateGoal).toHaveBeenCalledTimes(2);
  });

  // The next user was shown its title, and could sign it as theirs.
  it('is not asked about once the user has signed out', async () => {
    const app = await timedOut();
    let answered!: () => void;
    const goals = [{ id: signedIds()[0], title: TITLE, status: 'active' }];
    mockListGoals.mockReturnValueOnce(new Promise((r) => (answered = () => r(goals))));
    await link('Sign me up');
    await act(async () => router.dismissTo('/home-screen' as never));
    await act(async () => answered());
    expect(app.getPathname()).toBe('/home-screen');
    expect(alert).not.toHaveBeenCalled();
    expect(mockCreateGoal).toHaveBeenCalledTimes(1);
  });

  it('is asked about once on a screen, however often that one fails', async () => {
    await timedOut();
    saved();
    await link('Sign me up');
    mockCreateGoal.mockRejectedValueOnce(new Error('timeout'));
    await answer('Replace it');
    await link('Sign me up');
    expect(titles()).toEqual(['Is this the same goal?', 'Could not save']);
    const [first, second, third] = signedIds();
    expect([second, third]).toEqual([first, first]);
  });
});

// A tapped notification opens over the wizard, which used to stay under it.
it.each(['', '?onboarding=true'])('leaves no signed wizard under a page opened meanwhile %s', async (query) => {
  const app = await onStep2(query);
  await link('Looks right →');
  let signed!: () => void;
  mockCreateGoal.mockReturnValueOnce(new Promise<void>((r) => (signed = r)));
  await link('Sign me up');
  await act(async () => router.navigate('/(tabs)/home-screen' as never));
  expect(app.getPathname()).toBe('/home-screen');
  const names = () => app.getRouterState()!.routes[0].state!.routes.map((r) => r.name);

  await act(async () => signed());
  expect(app.getPathname()).toBe('/home-screen');
  expect(alert).not.toHaveBeenCalled();
  expect(names()).not.toContain('goal');
  expect(screen.queryByText('Sign me up')).toBeNull();
});

it('shows the help lines for a crisis, drafts nothing, and keeps the text and the way on by hand', async () => {
  const crisisResponse = 'Call or text 988';
  mockProposal = { title: RAW, safetyFlag: true, crisisResponse };
  (track as jest.Mock).mockClear();
  const app = await onStep2('', 'Next →');
  expect(alert.mock.calls.map(([title, text]) => [title, text])).toEqual([
    ['You matter more than any goal', crisisResponse],
  ]);
  expect(screen.getByLabelText('THE GOAL').props.value).toBe('');
  expect(track).not.toHaveBeenCalledWith('goal_draft_received');

  await act(async () => alert.mock.calls[0][2]?.[0].onPress?.());
  expect(app.getPathname()).toBe('/goal/goal-create-screen');
  expect(screen.getByDisplayValue(RAW)).toBeTruthy();

  mockProposal = null; // Skip asks for none
  await link('Skip — fill it in myself');
  expect(app.getPathname()).toBe('/goal/goal-propose-screen');
  expect(screen.getByLabelText('THE GOAL').props.value).toBe(RAW);
  expect(alert).toHaveBeenCalledTimes(1);
});

// A notification tapped in the meantime: OK closes the wizard's page under it.
it('leaves a page opened over the crisis alert where it is', async () => {
  mockProposal = { title: RAW, safetyFlag: true, crisisResponse: 'Call or text 988' };
  const app = await onStep2('', 'Next →');
  mockProposal = null;
  await act(async () => router.push('/home-screen' as never));
  await act(async () => alert.mock.calls[0][2]?.[0].onPress?.());
  expect(app.getPathname()).toBe('/home-screen');
  await act(async () => router.back());
  expect(app.getPathname()).toBe('/goal/goal-create-screen');
});
