/**
 * The AI draft's category is shown pre-selected, can be changed, and the
 * chosen value is what goes on to goal creation.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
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
    fireEvent.press(screen.getByText('Put something on the line'));

    const limitOf = (label: string) => screen.getByLabelText(label).props.maxLength;
    expect(limitOf('THE GOAL')).toBe(255);
    expect(limitOf('DETAIL')).toBe(2000);
    expect(limitOf('COST · WHAT IT TAKES')).toBe(1000);
    expect(limitOf('BENEFIT · WHY IT MATTERS')).toBe(1000);
    expect(limitOf("FAILURE · WHAT'S LOST")).toBe(1000);
    expect(limitOf('Stake amount')).toBe(8);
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

  it.each([
    ['Once', undefined],
    ['Daily', { frequency: 'daily' }],
    ['Weekly', { frequency: 'weekly' }],
  ])('sends %s for a goal written by hand', (name, repeatRule) => {
    mockProposal = null;
    mockParams = { raw: 'Read every night', skip: 'true' };
    render(<GoalProposeScreen />);
    expect(screen.getByRole('button', { name: 'Once', selected: true })).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name }));
    expect(sentGoal().repeatRule).toEqual(repeatRule);
  });

  it("keeps the draft's own rhythm and asks only when it has none", () => {
    const rule = { frequency: 'weekly', days: [1, 3] };
    mockProposal = { title: 'Read', repeatRule: rule };
    const { unmount } = render(<GoalProposeScreen />);
    expect(screen.queryByText('HOW OFTEN')).toBeNull();
    expect(sentGoal().repeatRule).toEqual(rule);
    unmount();

    mockProposal = { title: 'Read', repeatRule: { frequency: 'sometimes' } };
    render(<GoalProposeScreen />);
    expect(screen.getByText('HOW OFTEN')).toBeTruthy();
  });
});
