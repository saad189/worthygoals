/**
 * PRD §7.1: onboarding ends with a first goal. Confirming the mentor leads a
 * user with no goals into the wizard (mentor pre-selected) on top of today; a
 * user re-running onboarding with goals lands on today as before.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import ConfirmScreen from '../4-confirm-screen';

const mockRouter = {
  canDismiss: jest.fn(() => true),
  dismissAll: jest.fn(),
  replace: jest.fn(),
  push: jest.fn(),
};
let mockGoals = { goals: [] as unknown[], loading: false, error: null as string | null };

jest.mock('expo-router', () => ({
  // Getter: the factory runs on import, before mockRouter is initialised.
  get router() {
    return mockRouter;
  },
  useLocalSearchParams: () => ({ slug: 'goggs' }),
}));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock('@/services/onboarding.service', () => ({
  __esModule: true,
  default: { save: jest.fn(() => Promise.resolve()) },
}));
jest.mock('@/hooks/useGoals', () => ({ useGoals: () => mockGoals }));

const TODAY = '/(tabs)/home-screen';

describe('ConfirmScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGoals = { goals: [], loading: false, error: null };
  });

  it('clears the stack, lands on today, then opens the wizard with the mentor', () => {
    render(<ConfirmScreen />);
    fireEvent.press(screen.getByText("Let's go"));
    expect(mockRouter.dismissAll).toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith(TODAY);
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/goal/goal-create-screen',
      params: { mentor: 'goggs', onboarding: 'true' },
    });
  });

  it('"Later" goes to today without the wizard', () => {
    render(<ConfirmScreen />);
    fireEvent.press(screen.getByText('Later'));
    expect(mockRouter.replace).toHaveBeenCalledWith(TODAY);
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('holds "Let\'s go" while goals load, so a slow first fetch cannot skip the wizard', () => {
    mockGoals = { goals: [], loading: true, error: null };
    const { rerender } = render(<ConfirmScreen />);
    fireEvent.press(screen.getByRole('button', { name: "Let's go" }));
    expect(mockRouter.replace).not.toHaveBeenCalled();

    mockGoals = { goals: [], loading: false, error: null };
    rerender(<ConfirmScreen />);
    fireEvent.press(screen.getByText("Let's go"));
    expect(mockRouter.push).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: '/goal/goal-create-screen' }),
    );
  });

  // A brand-new user whose goals fetch failed used to land on an empty today
  // with no wizard and no "Later".
  it('goals failed to load: still offers the wizard, with "Later"', () => {
    mockGoals = { goals: [], loading: false, error: 'x' };
    render(<ConfirmScreen />);
    expect(screen.getByText('Later')).toBeTruthy();
    fireEvent.press(screen.getByText("Let's go"));
    expect(mockRouter.replace).toHaveBeenCalledWith(TODAY);
    expect(mockRouter.push).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: '/goal/goal-create-screen' }),
    );
  });

  it.each([
    ['already has goals', { goals: [{ id: '1' }], loading: false, error: null }],
    ['cached goals, refetch failed', { goals: [{ id: '1' }], loading: false, error: 'x' }],
  ])('%s: lands on today as before, no "Later"', (_label, state) => {
    mockGoals = state;
    render(<ConfirmScreen />);
    expect(screen.queryByText('Later')).toBeNull();
    fireEvent.press(screen.getByText("Let's go"));
    expect(mockRouter.replace).toHaveBeenCalledWith(TODAY);
    expect(mockRouter.push).not.toHaveBeenCalled();
  });
});
