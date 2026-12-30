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
const mockCloseExplain = jest.fn();
const mockCloseComplete = jest.fn();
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
      R.useImperativeHandle(ref, () => ({ open: mockOpenComplete, close: mockCloseComplete }));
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
      R.useImperativeHandle(ref, () => ({ open: mockOpenExplain, close: mockCloseExplain }));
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
let mockFocused = true;
let mockParams: { goalId?: string; taskId?: string } = {};
jest.mock('expo-router', () => ({
  router: { setParams: jest.fn() },
  useLocalSearchParams: () => mockParams,
  useNavigation: () => ({
    navigate: jest.fn(),
    goBack: jest.fn(),
    setOptions: jest.fn(),
    isFocused: () => mockFocused,
  }),
}));

const mockGoal = { id: 'g1', title: 'Run', status: 'active', mentorId: null };
const mockOtherGoal = { ...mockGoal, id: 'g2', title: 'Read' };
const mockTask = { id: 't1', title: '5k run', status: 'pending', updatedAt: new Date().toISOString() };
let mockTasks: unknown[] = [mockTask];

jest.mock('@/hooks/useGoals', () => ({
  useGoals: () => ({ goals: [mockGoal, mockOtherGoal], loading: false, error: null, refetch: jest.fn() }),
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
let mockSendingId: string | null = null;
const mockHook = () => ({
  complete: mockComplete,
  explain: mockExplain,
  submittingId: mockSendingId,
  mentorReaction: null,
  safetyFlag: false,
  clearReaction: jest.fn(),
});
let mockCrisis = {};
let mockCompletionCrisis = {};
type OnAnswered = (taskId: string, hasReaction: boolean, recorded?: boolean) => void;
const mockAnswered: Record<string, OnAnswered> = {};
jest.mock('@/hooks/useCompleteTask', () => ({
  useCompleteTask: (cb: OnAnswered) => {
    mockAnswered.Yes = cb;
    return { ...mockHook(), ...mockCompletionCrisis };
  },
}));
jest.mock('@/hooks/useExplainTask', () => ({
  useExplainTask: (cb: OnAnswered) => {
    mockAnswered['Not today'] = cb;
    return { ...mockHook(), ...mockCrisis };
  },
}));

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
      jest.advanceTimersByTime(300);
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

describe('the day of an answer', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date(2026, 9, 21, 0, 30) }));
  afterEach(() => jest.useRealTimers());

  it('carries its day from both sheets', () => {
    mockTasks = [{ ...mockTask, dueOn: '2026-10-20' }];
    render(<GoalListScreen />);
    fireEvent.press(screen.getByLabelText(`Open goal ${mockGoal.title}`));
    fireEvent.press(screen.getByLabelText(`Answer for ${mockTask.title}, yesterday`));
    act(() => mockAsk.onNotToday?.());
    act(() => {
      jest.advanceTimersByTime(300);
    });

    expect(mockAsk.taskDay).toBe('2026-10-20');
    expect(mockExplanationProps.taskDay).toBe('2026-10-20');
    act(() => mockExplanationProps.onSubmit({ reason: 'forgot' }, false));
    expect(mockExplain).toHaveBeenCalledWith('t1', { reason: 'forgot' }, '2026-10-20');
    act(() => mockCompletionProps.onSubmit({ moodScore: 3 }));
    expect(mockComplete).toHaveBeenCalledWith('t1', { moodScore: 3 }, '2026-10-20');
  });

  // "It's back tomorrow" was said with tomorrow's deleted.
  it.each([
    ['there tomorrow', '2026-10-22', null, false],
    ['only there later', '2026-10-23', null, true],
    // Until the hourly job has made it, after a change of how often.
    ['not made yet, with tomorrow deleted', null, ['2026-10-22'], true],
    ['not made yet, with a later day deleted', null, ['2026-10-23'], false],
  ])('tells the sheet whether the next one is %s', (_what, dueOn, deletedDays, notTomorrow) => {
    const today = { ...mockTask, repeatFrequency: 'daily', dueOn: '2026-10-21', deletedDays };
    mockTasks = dueOn ? [today, { ...today, id: 't2', parentTaskId: 't1', dueOn }] : [today];
    render(<GoalListScreen />);
    fireEvent.press(screen.getByLabelText(`Open goal ${mockGoal.title}`));
    fireEvent.press(screen.getByLabelText(`Answer for ${mockTask.title}, today, Daily`));
    act(() => mockAsk.onNotToday?.());
    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(mockExplanationProps.taskTitle).toBe(mockTask.title);
    expect(mockExplanationProps.notTomorrow).toBe(notTomorrow);
  });
});

// Two days missed, then today's was set to once.
it.each([
  ['done', 'completed', 'none', true],
  ['still open', 'pending', 'none', false],
  ['done, and it goes on', 'completed', 'daily', false],
])('tells the sheet whether the habit is over, with the last one %s', (_what, status, rhythm, ended) => {
  jest.useFakeTimers({ now: new Date(2026, 9, 21, 12) });
  const missed = { ...mockTask, repeatFrequency: 'daily', dueOn: '2026-10-19' };
  mockTasks = [
    { ...missed, id: 't3', parentTaskId: 't2', dueOn: '2026-10-21', status, repeatFrequency: rhythm },
    { ...missed, id: 't2', parentTaskId: 't1', dueOn: '2026-10-20' },
    missed,
  ];
  render(<GoalListScreen />);
  fireEvent.press(screen.getByLabelText(`Open goal ${mockGoal.title}`));
  fireEvent.press(screen.getByLabelText(/^Answer for .*Oct 19$/));
  act(() => mockAsk.onNotToday?.());
  act(() => {
    jest.advanceTimersByTime(300);
  });
  expect(mockExplanationProps.taskTitle).toBe(mockTask.title);
  expect(mockExplanationProps.ended).toBe(ended);
  jest.useRealTimers();
});

describe.each(['Yes', 'Not today'])('an answer that comes back late to the "%s" sheet', (which) => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("leaves the sheet open for the next task, and closes it for its own", () => {
    mockTasks = [mockTask, { ...mockTask, id: 't2', title: 'Stretch' }];
    render(<GoalListScreen />);
    fireEvent.press(screen.getByLabelText(`Open goal ${mockGoal.title}`));
    const open = (title: string) => {
      fireEvent.press(screen.getByLabelText(`Answer for ${title}`));
      act(() => (which === 'Yes' ? mockAsk.onYes : mockAsk.onNotToday)?.());
      act(() => void jest.advanceTimersByTime(300));
    };
    open('5k run');
    mockSendingId = 't1';
    const otherClose = which === 'Yes' ? mockCloseExplain : mockCloseComplete;
    otherClose.mockClear();
    open('Stretch');
    // Whatever the other sheet still showed, two would lie over each other.
    expect(otherClose).toHaveBeenCalled();
    const close = which === 'Yes' ? mockCloseComplete : mockCloseExplain;
    const sheet = which === 'Yes' ? mockCompletionProps : mockExplanationProps;
    close.mockClear();

    act(() => mockAnswered[which]('t1', false));
    expect(close).not.toHaveBeenCalled();
    expect(sheet.submitting).toBe(false);
    expect(sheet.taskTitle).toBe('Stretch');
    act(() => mockAnswered[which]('t2', false));
    // Only because the answer went through, so not from under "I'm not okay".
    expect(close.mock.calls).toEqual([[true]]);
    // It's still on screen, on its way down.
    expect(sheet.taskTitle).toBe('Stretch');
    mockSendingId = null;
  });
});

// The daily AI limit: no reaction, but the seriousness check is still to come.
it.each([
  [true, true, 0],
  [true, false, 1],
  [false, true, 1],
])('keeps the sheet for the check (asks: %s, recorded: %s)', (asks, recorded, closes) => {
  jest.useFakeTimers();
  mockTasks = [mockTask];
  render(<GoalListScreen />);
  fireEvent.press(screen.getByLabelText(`Open goal ${mockGoal.title}`));
  fireEvent.press(screen.getByLabelText(`Answer for ${mockTask.title}`));
  act(() => mockAsk.onNotToday?.());
  act(() => void jest.advanceTimersByTime(300));

  mockCloseExplain.mockClear();
  act(() => mockExplanationProps.onSubmit({ reason: 'forgot' }, asks));
  act(() => mockAnswered['Not today']('t1', false, recorded));
  expect(mockCloseExplain).toHaveBeenCalledTimes(closes);
  jest.useRealTimers();
});

// The tab bar stays in reach: with "Do you actually want this?" still up, a task
// tapped on today showed it over that task's goal, and "Let it go" let that one go.
it('closes a sheet about one goal when today opens another', () => {
  mockTasks = [];
  const { rerender } = render(<GoalListScreen />);
  fireEvent.press(screen.getByLabelText(`Open goal ${mockGoal.title}`));
  mockCloseExplain.mockClear();
  mockCloseComplete.mockClear();
  mockParams = { goalId: 'g2', taskId: 't9' };
  rerender(<GoalListScreen />);
  mockParams = {};
  expect(mockCloseExplain).toHaveBeenCalledTimes(1);
  expect(mockCloseComplete).toHaveBeenCalledTimes(1);
});

// The server may read the words after the user has gone back to the list, where
// there is no sheet to show the resources in, or to somewhere that covers it.
describe.each(['Yes', 'Not today'])('crisis words in the "%s" sheet', (which) => {
  let alert: jest.SpyInstance;
  beforeEach(() => {
    mockTasks = [mockTask];
    mockCloseExplain.mockClear();
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => {
    mockCrisis = mockCompletionCrisis = {};
    mockFocused = true;
    alert.mockRestore();
  });
  const openGoal = () => fireEvent.press(screen.getByLabelText(`Open goal ${mockGoal.title}`));
  const answerWhen = (away: () => void) => {
    const { rerender } = render(<GoalListScreen />);
    away();
    const crisis = { safetyFlag: true, mentorReaction: 'Call or text 988' };
    if (which === 'Yes') mockCompletionCrisis = crisis;
    else mockCrisis = crisis;
    rerender(<GoalListScreen />);
  };

  it.each<[string, () => void]>([
    ['the goal was left', () => undefined],
    ['the tab was changed', () => {
      openGoal();
      mockFocused = false;
    }],
    ['the next task is being asked about', () => {
      openGoal();
      fireEvent.press(screen.getByLabelText(`Answer for ${mockTask.title}`));
    }],
  ])('are answered with the resources when %s', (_when, away) => {
    answerWhen(away);
    expect(alert.mock.calls).toEqual([['You matter more than any goal', 'Call or text 988']]);
  });

  it('leave it to the sheet on the goal itself', () => {
    answerWhen(openGoal);
    expect(alert).not.toHaveBeenCalled();
    // The other sheet would lie over this one.
    expect(mockCloseExplain).toHaveBeenCalledTimes(which === 'Yes' ? 1 : 0);
  });

  // Two answers on their way: the second has no reaction (its mentor isn't
  // known, or it failed), and that closed the sheet the resources were in.
  it('stay up when another answer comes back with nothing to say', () => {
    let sentEarlier!: OnAnswered;
    answerWhen(() => {
      openGoal();
      sentEarlier = mockAnswered[which];
    });
    const close = which === 'Yes' ? mockCloseComplete : mockCloseExplain;
    close.mockClear();
    act(() => sentEarlier('t2', false));
    act(() => mockAnswered[which]('t2', false));
    expect(close).not.toHaveBeenCalled();
  });
});
