/**
 * Guards ECC-7 M1: "Yes" then "Not today" inside the 200 ms modal fade used to
 * schedule both timers, open both sheets and race complete() against explain()
 * on the same task. First answer wins now.
 *
 * Also guards the miss count handed to the explanation sheet: it went by
 * updatedAt, so editing an old miss counted as a miss this week.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import GoalListScreen from '../goal-list-screen';

const mockOpenComplete = jest.fn();
const mockOpenExplain = jest.fn();
const mockExplanationProps: Record<string, any> = {};
const mockCompletionProps: Record<string, any> = {};
const mockExplain = jest.fn();
const mockComplete = jest.fn();

jest.mock('@/components/CompletionSheet', () => {
  const R = require('react');
  return {
    __esModule: true,
    default: R.forwardRef((p: object, ref: any) => {
      Object.assign(mockCompletionProps, p);
      R.useImperativeHandle(ref, () => ({ open: mockOpenComplete, close: jest.fn() }));
      return null;
    }),
  };
});
jest.mock('@/components/ExplanationSheet', () => {
  const R = require('react');
  return {
    __esModule: true,
    default: R.forwardRef((p: object, ref: any) => {
      Object.assign(mockExplanationProps, p);
      R.useImperativeHandle(ref, () => ({ open: mockOpenExplain, close: jest.fn() }));
      return null;
    }),
  };
});
// Capture the modal's handlers so both answers can land in one act() — i.e.
// before the modal's hide has rendered, which is the real race.
const mockAsk: { onYes?: () => void; onNotToday?: () => void; taskDay?: string | null } = {};
jest.mock('@/components/DidYouDoIt', () => ({
  __esModule: true,
  default: (p: any) => {
    if (p.visible) Object.assign(mockAsk, p);
    return null;
  },
}));
jest.mock('expo-router', () => ({
  router: { setParams: jest.fn() },
  useLocalSearchParams: () => ({}),
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn() }),
}));

const mockGoal = { id: 'g1', title: 'Run', status: 'active', mentorId: null };
const mockTask = { id: 't1', title: '5k run', status: 'pending', updatedAt: new Date().toISOString() };
let mockTasks: unknown[] = [mockTask];

jest.mock('@/hooks/useGoals', () => ({
  useGoals: () => ({ goals: [mockGoal], loading: false, error: null, refetch: jest.fn() }),
  useSetGoalStatus: () => ({ setStatus: jest.fn(), updating: false }),
}));
jest.mock('@/hooks/useMentors', () => ({ useMentors: () => ({ mentors: [] }) }));
jest.mock('@/hooks/useTasks', () => ({
  useTasks: () => ({
    tasks: mockTasks,
    loading: false,
    error: null,
    refetch: jest.fn(),
    optimisticUpdateStatus: jest.fn(),
  }),
}));
const mockHook = () => ({
  complete: mockComplete,
  explain: mockExplain,
  submitting: false,
  mentorReaction: null,
  safetyFlag: false,
  clearReaction: jest.fn(),
});
let mockCrisis = {};
jest.mock('@/hooks/useCompleteTask', () => ({ useCompleteTask: () => mockHook() }));
jest.mock('@/hooks/useExplainTask', () => ({ useExplainTask: () => ({ ...mockHook(), ...mockCrisis }) }));

describe('Did you do it? — answer race', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('opens only the sheet for the first answer', () => {
    render(<GoalListScreen />);
    fireEvent.press(screen.getByLabelText(`Open goal ${mockGoal.title}`));
    fireEvent.press(screen.getByLabelText(`Answer for ${mockTask.title}`));

    act(() => {
      mockAsk.onYes?.();
      mockAsk.onNotToday?.();
    });
    act(() => {
      jest.runAllTimers();
    });

    expect(mockOpenComplete).toHaveBeenCalledTimes(1);
    expect(mockOpenExplain).not.toHaveBeenCalled();
  });
});

describe('misses this week', () => {
  // Wednesday Oct 21, 2026; the week starts on Monday the 19th.
  beforeEach(() => jest.useFakeTimers({ now: new Date(2026, 9, 21, 12) }));
  afterEach(() => jest.useRealTimers());

  it("counts by the task's own day, not by when it was last edited", () => {
    const miss = (id: string, dueOn: string) => ({
      ...mockTask,
      id,
      dueOn,
      status: 'skipped',
      updatedAt: '2026-10-21T08:00:00.000Z',
    });
    mockTasks = [miss('a', '2026-10-15'), miss('b', '2026-10-18'), miss('c', '2026-10-19')];
    render(<GoalListScreen />);
    fireEvent.press(screen.getByLabelText(`Open goal ${mockGoal.title}`));

    expect(mockExplanationProps.missCountThisWeek).toBe(1);
  });
});

describe("an answer for yesterday's task", () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date(2026, 9, 21, 0, 30) }));
  afterEach(() => jest.useRealTimers());

  it('carries its day from both sheets', () => {
    mockTasks = [{ ...mockTask, dueOn: '2026-10-20' }];
    render(<GoalListScreen />);
    fireEvent.press(screen.getByLabelText(`Open goal ${mockGoal.title}`));
    fireEvent.press(screen.getByLabelText(`Answer for ${mockTask.title}`));
    act(() => mockAsk.onNotToday?.());
    act(() => {
      jest.runAllTimers();
    });

    expect(mockAsk.taskDay).toBe('2026-10-20');
    expect(mockExplanationProps.taskDay).toBe('2026-10-20');
    act(() => mockExplanationProps.onSubmit({ reason: 'forgot' }));
    expect(mockExplain).toHaveBeenCalledWith('t1', { reason: 'forgot' }, '2026-10-20');
    act(() => mockCompletionProps.onSubmit({ moodScore: 3 }));
    expect(mockComplete).toHaveBeenCalledWith('t1', { moodScore: 3 }, '2026-10-20');
  });
});

// Pause closes the sheet; the server may read the words after the user has gone
// back to the list, where there is no sheet to show the resources in.
it('shows the crisis resources when the goal was left before the answer came', () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const { rerender } = render(<GoalListScreen />);
  mockCrisis = { safetyFlag: true, mentorReaction: 'Call or text 988' };
  rerender(<GoalListScreen />);
  expect(alert.mock.calls).toEqual([['Resources', 'Call or text 988']]);
  mockCrisis = {};
  alert.mockRestore();
});
