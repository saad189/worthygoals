/**
 * The AI draft's category is shown pre-selected, can be changed, and the
 * chosen value is what goes on to goal creation.
 */
import React from 'react';
import { AccessibilityInfo, StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { MAX_SCALE } from '@/components/ui/Text';
import GoalProposeScreen from '../goal-propose-screen';

const mockNavigate = jest.fn();
let mockProposal: Record<string, unknown> | null = null;
let mockParams: { raw: string; skip?: string } = { raw: 'Read more' };

jest.mock('expo-router', () => ({
  router: { back: jest.fn() },
  useNavigation: () => ({ navigate: mockNavigate }),
  useLocalSearchParams: () => mockParams,
}));
// goal-wizard-back-test has the way back, on real navigation.
jest.mock('@react-navigation/native', () => ({
  usePreventRemove: () => undefined,
}));
jest.mock('@/hooks/useGoalProposal', () => ({
  useGoalProposal: () => ({
    proposal: mockProposal,
    loading: false,
    error: null,
    propose: jest.fn(),
  }),
}));
jest.mock('@react-native-community/datetimepicker', () => () => null);

const sentGoal = () => {
  fireEvent.press(screen.getByText('Looks right →'));
  const params = mockNavigate.mock.calls[0][1] as { goalData: string };
  return JSON.parse(params.goalData);
};
const sentCategory = () => sentGoal().category;

describe('GoalProposeScreen category', () => {
  beforeEach(() => mockNavigate.mockClear());

  it('pre-selects the proposed category and sends the one the user picks', () => {
    mockProposal = { title: 'Read 12 books', category: 'knowledge' };
    render(<GoalProposeScreen />);

    expect(screen.getByRole('button', { name: 'knowledge', selected: true })).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'spiritual' }));

    expect(sentCategory()).toBe('spiritual');
  });

  it('sends no category when none was proposed (server default applies)', () => {
    mockProposal = { title: 'Read 12 books', category: 'HEALTH' };
    render(<GoalProposeScreen />);

    // "Once", of how often, is the only card already chosen.
    expect(
      screen.getAllByRole('button', { selected: true }).map((c) => c.props.accessibilityLabel),
    ).toEqual(['Once']);
    expect(sentCategory()).toBeUndefined();
  });
});

// Dec 26 QA, largest text size: "Knowle/dge", and inputs grew without a limit.
describe('GoalProposeScreen at the largest text size', () => {
  it('wraps the category cards instead of squeezing them below their word', () => {
    mockProposal = { title: 'Read 12 books' };
    render(<GoalProposeScreen />);

    const card = screen.getByRole('button', { name: 'knowledge' });
    expect(StyleSheet.flatten(card.props.style).flex).toBeUndefined();
    let row = card.parent;
    while (row && StyleSheet.flatten(row.props.style)?.flexDirection !== 'row') row = row.parent;
    expect(StyleSheet.flatten(row?.props.style).flexWrap).toBe('wrap');
  });

  it('limits how far the fields grow, as ui/Text does', () => {
    render(<GoalProposeScreen />);
    const input = screen.getByLabelText('THE GOAL');
    expect(input.props.maxFontSizeMultiplier).toBe(MAX_SCALE.body);
    expect(input.props.allowFontScaling).not.toBe(false);
  });
});

// Over a CreateGoalDto limit, signing failed with a 400 on every try.
describe('GoalProposeScreen length limits', () => {
  beforeEach(() => mockNavigate.mockClear());
  afterEach(() => {
    mockParams = { raw: 'Read more' };
  });

  it('caps typing in every text field', () => {
    mockProposal = { title: 'Read 12 books' };
    render(<GoalProposeScreen />);

    const limitOf = (label: string) => screen.getByLabelText(label).props.maxLength;
    expect(limitOf('THE GOAL')).toBe(255);
    expect(limitOf('DETAIL')).toBe(2000);
    expect(limitOf('COST · WHAT IT TAKES')).toBe(1000);
    expect(limitOf('BENEFIT · WHY IT MATTERS')).toBe(1000);
    expect(limitOf("FAILURE · WHAT'S LOST")).toBe(1000);
  });

  it('cuts an AI draft down to what the server accepts', () => {
    const long = 'x'.repeat(3000);
    mockProposal = {
      title: long,
      description: long,
      costText: long,
      benefitText: long,
      failureText: long,
    };
    render(<GoalProposeScreen />);

    const goal = sentGoal();
    expect(goal.title).toHaveLength(255);
    expect(goal.description).toHaveLength(2000);
    expect(goal.costText).toHaveLength(1000);
    expect(goal.benefitText).toHaveLength(1000);
    expect(goal.failureText).toHaveLength(1000);
  });

  it('keeps all of a long step 1 text when the draft is skipped', () => {
    const raw = 'run '.repeat(200).trim();
    mockProposal = null;
    mockParams = { raw, skip: 'true' };
    render(<GoalProposeScreen />);

    const goal = sentGoal();
    expect(goal.title).toBe('run '.repeat(20).trim());
    expect(goal.description).toBe(raw);
  });

  it.each([
    [
      'at a sentence end',
      'I want to learn to swim. Not for races. I grew up by a lake and I was always the one on the shore.',
      'I want to learn to swim. Not for races',
    ],
    [
      'at a word, not at an early full stop',
      'Dr. Shah says I have to walk for thirty minutes on every working day until the spring comes',
      'Dr. Shah says I have to walk for thirty minutes on every working day until the',
    ],
    ['nowhere when it fits', 'Read every night', 'Read every night'],
  ])('cuts the title %s', (_where, raw, title) => {
    mockProposal = null;
    mockParams = { raw, skip: 'true' };
    render(<GoalProposeScreen />);
    const goal = sentGoal();
    expect(goal.title).toBe(title);
    expect(goal.description).toBe(raw === title ? undefined : raw);
  });

  // The boxes scrolled inside and kept the swipe, so the button was out of reach.
  it('lets the page scroll, not the long texts', () => {
    mockProposal = { title: 'Read 12 books' };
    render(<GoalProposeScreen />);
    expect(screen.getByLabelText('DETAIL').props.scrollEnabled).toBe(false);
  });
});

// A blank amount went on as no stake, and a ninth digit was dropped: both without a word.
describe('GoalProposeScreen stake', () => {
  const announce = AccessibilityInfo.announceForAccessibility as jest.Mock;
  const BLANK = 'Put in an amount, or switch it off.';
  const TOO_MUCH = 'Too much. Keep it under 100 million.';
  const amount = () => screen.getByLabelText(/^Amount you forfeit if you quit/);
  const next = () => fireEvent.press(screen.getByText('Looks right →'));

  beforeEach(() => {
    mockNavigate.mockClear();
    announce.mockClear();
    mockProposal = { title: 'Read 12 books' };
    render(<GoalProposeScreen />);
    fireEvent.press(screen.getByText('Put something on the line'));
  });

  it.each(['', '0', '0.00', '.'])('stops on "%s", says why each time and keeps the rest', (typed) => {
    fireEvent.changeText(screen.getByLabelText('DETAIL'), 'one a month');
    fireEvent.changeText(amount(), typed);
    expect(screen.queryByText(BLANK)).toBeNull();
    next();
    next();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(screen.getByText(BLANK)).toBeTruthy();
    expect(announce.mock.calls).toEqual([[BLANK], [BLANK]]);
    expect(screen.getByDisplayValue('one a month')).toBeTruthy();

    fireEvent.press(screen.getByText('Put something on the line'));
    expect(screen.queryByText(BLANK)).toBeNull();
    expect(sentGoal().stakeAmount).toBeUndefined();
  });

  it('keeps every digit of an amount over the limit, and says it is too much', () => {
    fireEvent.changeText(amount(), '99999999.99');
    expect(screen.queryByText(TOO_MUCH)).toBeNull();
    fireEvent.changeText(amount(), '100000000');
    expect(amount().props.value).toBe('100000000');
    expect(amount().props.maxLength).toBeUndefined(); // it would cut a paste
    expect(announce.mock.calls).toEqual([[TOO_MUCH]]);
    next();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(screen.getByText(TOO_MUCH)).toBeTruthy();
  });

  it.each([
    ['12,50', 12.5],
    ['1250,50', 1250.5],
    ['1250.50', 1250.5],
    ['Rs. 50', 50],
    ['रु. 50', 50], // a vowel mark before the full stop
    ['1,000', 1000],
    ['1,234,567.89', 1234567.89],
    ['1,00,000', 100000], // grouped as in India and Pakistan
    ['12,50 \u20ac', 12.5],
    ['\u0661\u0662\u066b\u0665', 12.5],
    ['99999999.99', 99999999.99],
  ])('reads %s as %d', (typed, sent) => {
    fireEvent.changeText(amount(), typed);
    expect(sentGoal().stakeAmount).toBe(sent);
  });

  // 1.250 is a thousand and more in half of Europe. It was cut to 1.25 without a word.
  it.each(['1.250', '0,125', '1.250,50', '1250,505', '12.500'])(
    'does not guess what %s means',
    (typed) => {
      fireEvent.changeText(amount(), typed);
      expect(screen.getByText('Write it like 1250 or 1250.50.')).toBeTruthy();
      next();
      expect(mockNavigate).not.toHaveBeenCalled();
    },
  );

  it('offers a decimal key, and one line above the box whatever is typed', () => {
    const HELP = 'A promise to yourself. No money moves.';
    expect(amount().props.keyboardType).toBe('decimal-pad');
    expect(screen.getByText(HELP)).toBeTruthy();
    fireEvent.changeText(amount(), '100000000');
    expect(screen.getByText(TOO_MUCH)).toBeTruthy();
    expect(screen.queryByText(HELP)).toBeNull(); // a second line would move the box
    expect(amount().props.accessibilityHint).toBe(HELP);
  });
});

it('says what is missing while the page cannot go on', () => {
  mockNavigate.mockClear();
  mockProposal = null;
  render(<GoalProposeScreen />);
  expect(screen.getByText('Give the goal a name first.')).toBeTruthy();
  // One character can be a whole name: this one is "run".
  fireEvent.changeText(screen.getByLabelText('THE GOAL'), '\u8dd1');
  expect(screen.queryByText('Give the goal a name first.')).toBeNull();
  expect(sentGoal().title).toBe('\u8dd1');
});

// The field showed nothing for these, but sent them on: a date in words is a
// 400 on every try, and a timestamp set a deadline the user never saw.
describe('GoalProposeScreen deadline', () => {
  beforeEach(() => mockNavigate.mockClear());

  it.each([
    ['2027-06-14', '2027-06-14'],
    ['2027-06-14T00:00:00.000Z', '2027-06-14'],
    ['June 14, 2027', undefined],
    ['2027-06', undefined],
  ])('sends the draft deadline %s as %s, the day it shows', (deadline, sent) => {
    mockProposal = { title: 'Read 12 books', deadline };
    render(<GoalProposeScreen />);
    expect(!!screen.queryByText('Tap to pick a date')).toBe(!sent);
    expect(!!screen.queryByText(/14.*2027/)).toBe(!!sent);
    expect(sentGoal().deadline).toBe(sent);
  });
});

// A goal typed by hand got one single task, so a daily goal died on day two.
describe('GoalProposeScreen how often', () => {
  beforeEach(() => mockNavigate.mockClear());
  afterEach(() => {
    mockParams = { raw: 'Read more' };
  });

  // Oct 3 2026 is a Saturday, Oct 4 a Sunday.
  beforeEach(() => jest.useFakeTimers({ now: new Date(2026, 9, 3, 12) }));
  afterEach(() => jest.useRealTimers());

  const chosen = () =>
    screen
      .getAllByRole('button', { selected: true })
      .map((c) => c.props.accessibilityLabel as string);
  const tap = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
  const byHand = () => {
    mockProposal = null;
    mockParams = { raw: 'Read every night', skip: 'true' };
    render(<GoalProposeScreen />);
  };

  it.each([
    ['Once', undefined],
    ['Daily', { frequency: 'daily' }],
    ['Weekly', { frequency: 'weekly', days: [6] }],
    ['Monthly', { frequency: 'monthly' }],
  ])('sends %s for a goal written by hand', (name, repeatRule) => {
    byHand();
    expect(chosen()).toEqual(['Once']);
    expect(screen.queryByRole('button', { name: 'Monday' })).toBeNull();
    tap(name);
    expect(screen.getByText('Starts today.')).toBeTruthy();
    expect(sentGoal().repeatRule).toEqual(repeatRule);
  });

  it.each([
    [{ frequency: 'weekly', days: [2, 4] }, ['Weekly', 'Tuesday', 'Thursday'], 'Tuesday'],
    [{ frequency: 'weekly', days: [3, 6] }, ['Weekly', 'Wednesday', 'Saturday'], 'today'],
    [{ frequency: 'weekly', days: [5, 7] }, ['Weekly', 'Friday', 'Sunday'], 'Sunday'],
    [{ frequency: 'daily' }, ['Daily'], 'today'],
    [{ frequency: 'monthly' }, ['Monthly'], 'today'],
    [undefined, ['Once'], 'today'],
  ])('shows the rhythm of the draft %j and sends the same', (repeatRule, shown, starts) => {
    mockProposal = { title: 'Swim', repeatRule };
    render(<GoalProposeScreen />);
    expect(chosen()).toEqual(shown);
    expect(screen.getByText(`Starts ${starts}.`)).toBeTruthy();
    expect(sentGoal().repeatRule).toEqual(repeatRule);
  });

  it('sends the days that were picked, in order, and never none', () => {
    byHand();
    tap('Weekly');
    tap('Saturday'); // the only one: stays, and says why
    expect(chosen()).toEqual(['Weekly', 'Saturday']);
    expect(screen.getByText('Pick at least one day.')).toBeTruthy();
    tap('Tuesday');
    expect(screen.queryByText('Pick at least one day.')).toBeNull();
    tap('Saturday');
    expect(screen.getByText('Starts Tuesday.')).toBeTruthy();
    tap('Monday');
    // Looking at another choice does not lose them.
    tap('Daily');
    tap('Weekly');
    expect(chosen()).toEqual(['Weekly', 'Monday', 'Tuesday']);
    expect(screen.getByText('Starts Monday.')).toBeTruthy();
    expect(sentGoal().repeatRule).toEqual({ frequency: 'weekly', days: [1, 2] });
  });

  it('sends all seven days as daily, which is how they are kept', () => {
    mockProposal = { title: 'Swim', repeatRule: { frequency: 'weekly', days: [1, 2, 3, 4, 5, 6] } };
    render(<GoalProposeScreen />);
    tap('Sunday');
    expect(sentGoal().repeatRule).toEqual({ frequency: 'daily' });
  });
});
