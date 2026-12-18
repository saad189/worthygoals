/**
 * The AI draft's category is shown pre-selected, can be changed, and the
 * chosen value is what goes on to goal creation.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import GoalProposeScreen from '../goal-propose-screen';

const mockNavigate = jest.fn();
let mockProposal: Record<string, unknown> | null = null;

jest.mock('expo-router', () => ({
  useNavigation: () => ({ navigate: mockNavigate }),
  useLocalSearchParams: () => ({ raw: 'Read more' }),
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

const sentCategory = () => {
  fireEvent.press(screen.getByText('Looks right →'));
  const params = mockNavigate.mock.calls[0][1] as { goalData: string };
  return JSON.parse(params.goalData).category;
};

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

    expect(screen.queryByRole('button', { selected: true })).toBeNull();
    expect(sentCategory()).toBeUndefined();
  });
});
