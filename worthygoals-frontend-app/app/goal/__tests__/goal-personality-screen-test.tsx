/**
 * The wizard's last step pre-selects a mentor. "Set a goal with Goggs" used to
 * land on Marcus: the mentor was never passed through, and the fallback read
 * an onboarding value that is empty after a sign-in on a fresh install.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

import GoalPersonalityScreen from '../goal-personality-screen';

let mockParams: Record<string, string | undefined> = {};
let mockProfileSlug: string | null = null;

jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), dismissTo: jest.fn() },
  useLocalSearchParams: () => mockParams,
  useNavigation: () => ({ setOptions: jest.fn(), getParent: jest.fn() }),
}));
// goal-wizard-back-test has the way back, on real navigation.
jest.mock('@react-navigation/native', () => ({ usePreventRemove: () => undefined }));
jest.mock('@/hooks/useProfile', () => ({
  useProfile: () => ({ mentorSlug: mockProfileSlug }),
}));
jest.mock('@/hooks/useMentors', () => ({
  useMentors: () => ({ resolveMentorId: jest.fn(async () => 7) }),
}));
const mockUseCreateGoal = jest.fn((_opts?: { onboarding?: boolean }) => ({
  createGoal: jest.fn(),
  saving: false,
}));
jest.mock('@/hooks/useCreateGoal', () => ({
  useCreateGoal: (opts?: { onboarding?: boolean }) => mockUseCreateGoal(opts),
}));

const selectedName = () =>
  within(screen.getByRole('button', { selected: true })).getByText(/^(Marcus|Lyra|Goggs)$/)
    .props.children;

describe('GoalPersonalityScreen pre-selection', () => {
  beforeEach(() => {
    mockParams = { goalData: JSON.stringify({ title: 'Run' }) };
    mockProfileSlug = null;
  });

  it('selects the mentor the goal was started from', () => {
    mockParams.mentor = 'goggs';
    mockProfileSlug = 'lyra';
    render(<GoalPersonalityScreen />);
    expect(selectedName()).toBe('Goggs');
  });

  it("falls back to the user's own mentor from the profile", () => {
    mockProfileSlug = 'lyra';
    render(<GoalPersonalityScreen />);
    expect(selectedName()).toBe('Lyra');
  });

  it('ignores an unknown mentor param and falls back to Marcus', () => {
    mockParams.mentor = 'not-a-mentor';
    render(<GoalPersonalityScreen />);
    expect(selectedName()).toBe('Marcus');
  });
});

describe('GoalPersonalityScreen landing after signing', () => {
  const { router } = jest.requireMock('expo-router');
  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = { goalData: JSON.stringify({ title: 'Run' }) };
  });

  it('a goal from the goals tab lands on the goals list', async () => {
    render(<GoalPersonalityScreen />);
    fireEvent.press(screen.getByText('Sign me up'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/(tabs)/goal-list-screen'));
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(mockUseCreateGoal).toHaveBeenCalledWith({ onboarding: false });
  });

  it("onboarding's first goal pops back to today", async () => {
    mockParams.onboarding = 'true';
    render(<GoalPersonalityScreen />);
    fireEvent.press(screen.getByText('Sign me up'));
    await waitFor(() => expect(router.dismissTo).toHaveBeenCalledWith('/(tabs)/home-screen'));
    expect(router.replace).not.toHaveBeenCalled();
    // goal_signed carries the flag (M7).
    expect(mockUseCreateGoal).toHaveBeenCalledWith({ onboarding: true });
  });
});
