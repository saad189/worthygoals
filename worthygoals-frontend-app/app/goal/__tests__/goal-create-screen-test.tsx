/**
 * Onboarding now ends in this wizard. goal_wizard_started must fire once for
 * that entry too (not again on re-render), and "Skip" must keep the
 * onboarding flag so the run still reaches signing.
 */
import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

import GoalCreateScreen from '../goal-create-screen';
import { track } from '@/services/observability';

const mockNavigate = jest.fn();

let mockParams: { mentor?: string; onboarding?: string };

jest.mock('expo-router', () => ({
  router: { back: jest.fn() },
  useNavigation: () => ({ navigate: mockNavigate }),
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/services/observability', () => ({ track: jest.fn() }));
const mockShowInfo = jest.fn();
jest.mock('@/hooks/useToastNotification', () => ({
  useToast: () => ({ showInfoMessage: mockShowInfo }),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { mentor: 'goggs', onboarding: 'true' };
});

it('has a way back when opened from inside the app, not in onboarding', () => {
  const { unmount } = render(<GoalCreateScreen />);
  expect(screen.queryByRole('button', { name: 'Go back' })).toBeNull();
  unmount();

  mockParams = {};
  render(<GoalCreateScreen />);
  fireEvent.press(screen.getByRole('button', { name: 'Go back' }));
  expect(router.back).toHaveBeenCalledTimes(1);
});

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

it('stops at the 1000 characters the draft endpoint accepts, and says so', () => {
  render(<GoalCreateScreen />);
  const field = screen.getByLabelText('Describe your goal');
  expect(field.props.maxLength).toBe(1000);
  fireEvent.changeText(field, 'x'.repeat(999));
  expect(screen.queryByText(/That's all that fits/)).toBeNull();
  fireEvent.changeText(field, 'x'.repeat(1000));
  expect(screen.getByText("That's all that fits. The short version is enough.")).toBeTruthy();
});

// The line under the field is behind the keyboard, for typing and for a paste.
it('says it above the keyboard too, once each time the text gets there', () => {
  const FULL = "That's all that fits. The short version is enough.";
  render(<GoalCreateScreen />);
  const field = screen.getByLabelText('Describe your goal');
  fireEvent.changeText(field, 'x'.repeat(1000));
  fireEvent.changeText(field, 'y'.repeat(1000));
  expect(mockShowInfo.mock.calls).toEqual([[FULL]]);
  expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledTimes(1);
  fireEvent.changeText(field, 'y'.repeat(999));
  fireEvent.changeText(field, 'y'.repeat(1000));
  expect(mockShowInfo).toHaveBeenCalledTimes(2);
});
