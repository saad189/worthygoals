/**
 * The app's first render test.
 *
 * Drilling into a goal mounts CompletionSheet and ExplanationSheet, i.e. two
 * @gorhom/bottom-sheet mounts. On bottom-sheet v4 against reanimated 4 that
 * throws (the lib calls useWorkletCallback / useAnimatedGestureHandler, both
 * removed in reanimated 4), so every goal drill-in crashed the app. Nothing
 * caught it: npm accepted the peer range, `tsc` skipped the lib under
 * skipLibCheck, and no test had ever rendered a screen.
 *
 * The drill-in press matters — rendering the goals list alone does NOT mount
 * the sheets and passes even on the broken version. Verified: with
 * @gorhom/bottom-sheet@4.6.4 installed this test fails.
 *
 * Keep this test rendering a real screen. Its value is not the assertion, it is
 * that a native-module or New Architecture break in the render path fails CI
 * instead of shipping.
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import GoalListScreen from '../goal-list-screen';

let mockParams: { goalId?: string; taskId?: string } = {};
const mockSetParams = jest.fn();
jest.mock('expo-router', () => ({
  router: { setParams: (p: unknown) => mockSetParams(p) },
  useLocalSearchParams: () => mockParams,
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn() }),
}));

// DidYouDoIt is a native Modal with its own SafeAreaProvider, which renders
// nothing under jest; stand in a marker for "the answer moment is open".
jest.mock('@/components/DidYouDoIt', () => {
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: (p: { visible: boolean; taskTitle?: string }) =>
      p.visible ? <Text>{`Did you do it: ${p.taskTitle}`}</Text> : null,
  };
});

// The data layer is not under test here — the render path is.
const GOAL = { id: 'g1', title: 'Run a half marathon', status: 'active', mentorId: null };
let mockGoals: Array<typeof GOAL> = [GOAL];
const mockSetStatus = jest.fn();

jest.mock('@/hooks/useGoals', () => ({
  useGoals: () => ({ goals: mockGoals, loading: false, error: null, refetch: jest.fn() }),
  useSetGoalStatus: () => ({ setStatus: mockSetStatus, updating: false }),
}));
jest.mock('@/hooks/useMentors', () => ({ useMentors: () => ({ mentors: [] }) }));
const TASK = { id: 't1', goalId: 'g1', title: 'Run 5k', status: 'pending', updatedAt: '2026-10-19' };
let mockTasks: unknown[] = [];
jest.mock('@/hooks/useTasks', () => ({
  useTasks: (goalId: string | null) => ({
    tasks: goalId ? mockTasks : [],
    loading: false,
    error: null,
    refetch: jest.fn(),
    optimisticUpdateStatus: jest.fn(),
  }),
}));
jest.mock('@/hooks/useCompleteTask', () => ({
  useCompleteTask: () => ({
    complete: jest.fn(),
    submitting: false,
    mentorReaction: null,
    safetyFlag: false,
    clearReaction: jest.fn(),
  }),
}));
jest.mock('@/hooks/useExplainTask', () => ({
  useExplainTask: () => ({
    explain: jest.fn(),
    submitting: false,
    mentorReaction: null,
    safetyFlag: false,
    clearReaction: jest.fn(),
  }),
}));

describe('GoalListScreen', () => {
  beforeEach(() => {
    mockParams = {};
    mockTasks = [];
    mockGoals = [GOAL];
    mockSetParams.mockClear();
    mockSetStatus.mockClear();
  });

  it('renders the goals list', () => {
    render(<GoalListScreen />);
    expect(screen.getByText(GOAL.title)).toBeTruthy();
  });

  it('drills into a goal without throwing, mounting both bottom sheets', () => {
    render(<GoalListScreen />);

    expect(() =>
      fireEvent.press(screen.getByLabelText(`Open goal ${GOAL.title}`)),
    ).not.toThrow();

    // Back affordance only exists in the drilled-in view, which is the branch
    // that mounts CompletionSheet and ExplanationSheet.
    expect(screen.getByLabelText('Back to goals')).toBeTruthy();
  });

  // Oct 17 QA: tapping a task on the today screen only opened the goals tab.
  it('opens the answer moment for the task the today screen links to', () => {
    mockParams = { goalId: GOAL.id, taskId: TASK.id };
    mockTasks = [TASK];
    render(<GoalListScreen />);

    expect(screen.getByLabelText('Back to goals')).toBeTruthy();
    expect(screen.getByText(`Did you do it: ${TASK.title}`)).toBeTruthy();
    expect(mockSetParams).toHaveBeenCalledWith({ goalId: undefined, taskId: undefined });
  });

  it('does not open the answer moment without a linked task', () => {
    mockTasks = [TASK];
    render(<GoalListScreen />);
    fireEvent.press(screen.getByLabelText(`Open goal ${GOAL.title}`));
    expect(screen.queryByText(`Did you do it: ${TASK.title}`)).toBeNull();
  });

  // The next occurrence of a repeating task exists before its day comes.
  // Answering it today left nothing for tomorrow.
  describe('a task due on a later day', () => {
    const on = (dueOn: string | null) => ({ ...TASK, dueOn });
    const openGoal = () => fireEvent.press(screen.getByLabelText(`Open goal ${GOAL.title}`));

    beforeEach(() => jest.useFakeTimers({ now: new Date(2026, 9, 21, 23, 30) }));
    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    it("shows tomorrow's as tomorrow, for VoiceOver too, and can't be answered", () => {
      mockTasks = [on('2026-10-22')];
      render(<GoalListScreen />);
      openGoal();

      expect(screen.getByText('tomorrow')).toBeTruthy();
      expect(screen.queryByText('tap to answer ›')).toBeNull();
      expect(screen.queryByLabelText(`Answer for ${TASK.title}`)).toBeNull();
      const card = screen.getByLabelText(`${TASK.title}, tomorrow`);
      expect(card.props.accessibilityState).toEqual({ disabled: true });
      fireEvent.press(card);
      expect(screen.queryByText(`Did you do it: ${TASK.title}`)).toBeNull();
    });

    it('shows a further day as a short date', () => {
      mockTasks = [on('2026-10-28')];
      render(<GoalListScreen />);
      openGoal();
      expect(screen.getByLabelText(/^Run 5k, .*28/)).toBeTruthy();
      expect(screen.queryByText('tomorrow')).toBeNull();
    });

    it.each([['today', '2026-10-21'], ['an earlier day', '2026-10-20'], ['no day', null]])(
      'still answers a task due %s',
      (_when, dueOn) => {
        mockTasks = [on(dueOn)];
        render(<GoalListScreen />);
        openGoal();
        fireEvent.press(screen.getByLabelText(`Answer for ${TASK.title}`));
        expect(screen.getByText(`Did you do it: ${TASK.title}`)).toBeTruthy();
      },
    );

    it('is not opened by a link either', () => {
      mockParams = { goalId: GOAL.id, taskId: TASK.id };
      mockTasks = [on('2026-10-22')];
      render(<GoalListScreen />);
      expect(screen.getByLabelText('Back to goals')).toBeTruthy();
      expect(screen.queryByText(`Did you do it: ${TASK.title}`)).toBeNull();
      expect(mockSetParams).toHaveBeenCalledWith({ goalId: undefined, taskId: undefined });
    });

    it('becomes answerable when the app is reopened on its day', () => {
      const listeners: Array<(state: string) => void> = [];
      jest.spyOn(AppState, 'addEventListener').mockImplementation((_, fn) => {
        listeners.push(fn as (state: string) => void);
        return { remove: jest.fn() } as never;
      });
      mockTasks = [on('2026-10-22')];
      render(<GoalListScreen />);
      openGoal();

      jest.setSystemTime(new Date(2026, 9, 22, 7, 0));
      act(() => listeners.forEach((fn) => fn('active')));
      expect(screen.getByLabelText(`Answer for ${TASK.title}`)).toBeTruthy();
    });
  });

  describe('pause / let it go', () => {
    it('pauses an active goal from its task list', () => {
      mockTasks = [TASK];
      render(<GoalListScreen />);
      fireEvent.press(screen.getByLabelText(`Open goal ${GOAL.title}`));
      fireEvent.press(screen.getByText('pause this goal'));
      expect(mockSetStatus).toHaveBeenCalledWith('g1', 'paused');
    });

    it('lists a paused goal below active ones, labelled, and resumes it', () => {
      const paused = { ...GOAL, id: 'g0', title: 'Learn Urdu', status: 'paused' };
      mockGoals = [paused, GOAL];
      mockTasks = [TASK];
      render(<GoalListScreen />);

      const titles = screen.getAllByText(/Run a half marathon|Learn Urdu/).map(
        (n) => n.props.children,
      );
      expect(titles).toEqual(['Run a half marathon', 'Learn Urdu']);

      fireEvent.press(screen.getByLabelText('Open goal Learn Urdu, paused'));
      expect(screen.getByText('Paused')).toBeTruthy();
      // Its pending task can't be answered while it's paused.
      expect(screen.queryByText('tap to answer ›')).toBeNull();
      expect(screen.queryByText('pause this goal')).toBeNull();

      fireEvent.press(screen.getByText('Resume this goal'));
      expect(mockSetStatus).toHaveBeenCalledWith('g0', 'active');
    });

    it('offers a let-go goal back', () => {
      mockGoals = [{ ...GOAL, status: 'archived' }];
      render(<GoalListScreen />);
      fireEvent.press(screen.getByLabelText(`Open goal ${GOAL.title}, let go`));
      fireEvent.press(screen.getByText('Bring it back'));
      expect(mockSetStatus).toHaveBeenCalledWith('g1', 'active');
    });
  });
});
