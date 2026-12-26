/**
 * Onboarding now ends in this wizard. goal_wizard_started must fire once for
 * that entry too (not again on re-render), and "Skip" must keep the
 * onboarding flag so the run still reaches signing.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import GoalCreateScreen from '../goal-create-screen';
import { track } from '@/services/observability';

const mockNavigate = jest.fn();

jest.mock('expo-router', () => ({
  useNavigation: () => ({ navigate: mockNavigate }),
  useLocalSearchParams: () => ({ mentor: 'goggs', onboarding: 'true' }),
}));
jest.mock('@/services/observability', () => ({ track: jest.fn() }));

it('onboarding entry: goal_wizard_started fires once, Skip keeps the onboarding run', () => {
  const { rerender } = render(<GoalCreateScreen />);
  rerender(<GoalCreateScreen />);

  expect(track).toHaveBeenCalledTimes(1);
  expect(track).toHaveBeenCalledWith('goal_wizard_started', { from_mentor: true, onboarding: true });

  fireEvent.press(screen.getByText('Skip — fill it in myself'));
  expect(mockNavigate.mock.calls[0][1]).toEqual(
    expect.objectContaining({ skip: 'true', mentor: 'goggs', onboarding: 'true' }),
  );
});

it('stops at the 1000 characters the draft endpoint accepts', () => {
  render(<GoalCreateScreen />);
  expect(screen.getByLabelText('Describe your goal').props.maxLength).toBe(1000);
});
