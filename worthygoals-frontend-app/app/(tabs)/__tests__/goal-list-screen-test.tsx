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
import { AppState, FlatList } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

import { Screen } from '@/components/ui';
import GoalListScreen from '../goal-list-screen';

let mockParams: { goalId?: string; taskId?: string } = {};
const mockSetParams = jest.fn();
const mockNavigate = jest.fn();
jest.mock('expo-router', () => ({
  router: { setParams: (p: unknown) => mockSetParams(p) },
  useLocalSearchParams: () => mockParams,
  useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn(), setOptions: jest.fn() }),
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
let mockGoals: Array<typeof GOAL & Record<string, unknown>> = [GOAL];
const mockRefetchGoals = jest.fn();
const mockRefetchTasks = jest.fn();
const mockSetStatus = jest.fn();

jest.mock('@/hooks/useGoals', () => ({
  useGoals: () => ({ goals: mockGoals, loading: false, error: null, refetch: mockRefetchGoals }),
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
    refetch: mockRefetchTasks,
    optimisticUpdateStatus: jest.fn(),
  }),
}));
jest.mock('@/hooks/useCompleteTask', () => ({
  useCompleteTask: () => ({
    complete: jest.fn(),
    submittingId: null,
    mentorReaction: null,
    safetyFlag: false,
    clearReaction: jest.fn(),
  }),
}));
jest.mock('@/hooks/useExplainTask', () => ({
  useExplainTask: () => ({
    explain: jest.fn(),
    submittingId: null,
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
    mockRefetchGoals.mockReset().mockResolvedValue({ data: [GOAL] });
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

    // Beside the page, which starts below the clock: inside it the sheets came
    // out too short and the dimming stopped at the clock.
    const hidden = { includeHiddenElements: true };
    expect(screen.getByText('Done.', hidden)).toBeTruthy();
    expect(within(screen.UNSAFE_getByType(Screen)).queryByText('Done.', hidden)).toBeNull();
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
      expect(screen.queryByText(/tap to answer/)).toBeNull();
      expect(screen.queryByLabelText(/^Answer for/)).toBeNull();
      const card = screen.getByLabelText(`${TASK.title}, tomorrow`);
      // Only read: a disabled button is announced as dimmed.
      expect(card.props).toMatchObject({ accessible: true });
      expect(card.props.accessibilityRole).toBeUndefined();
      expect(card.props.accessibilityState).toBeUndefined();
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

    it.each([
      ['today', '2026-10-21', ', today'],
      ['yesterday', '2026-10-20', ', yesterday'],
      ['before that', '2026-10-19', ', missed, Mon, Oct 19'],
      ['on no day', null, ''],
    ])(
      'still answers a task due %s, and says so',
      (_when, dueOn, said) => {
        mockTasks = [on(dueOn)];
        render(<GoalListScreen />);
        openGoal();
        fireEvent.press(screen.getByLabelText(`Answer for ${TASK.title}${said}`));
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
      expect(screen.getByLabelText(`Answer for ${TASK.title}, today`)).toBeTruthy();
    });

    it('becomes answerable when midnight passes with the page open', () => {
      mockTasks = [on('2026-10-22')];
      render(<GoalListScreen />);
      openGoal();
      act(() => void jest.advanceTimersByTime(31 * 60_000));
      expect(screen.getByLabelText(`Answer for ${TASK.title}, today`)).toBeTruthy();
    });

    // The page looks at the clock once a minute; a tap on today can be sooner.
    it("opens today's question for a tap just after midnight", () => {
      mockTasks = [on('2026-10-22')];
      const { rerender } = render(<GoalListScreen />);
      jest.setSystemTime(new Date(2026, 9, 22, 0, 0, 20));
      mockParams = { goalId: GOAL.id, taskId: TASK.id };
      rerender(<GoalListScreen />);
      expect(screen.getByText(`Did you do it: ${TASK.title}`)).toBeTruthy();
    });

    // A daily goal is a list of cards with the same name.
    it('names the day and the answer of the ones that are over', () => {
      mockTasks = [
        { ...on('2026-10-19'), id: 'a', status: 'completed' },
        { ...on('2026-10-20'), id: 'b', status: 'skipped' },
        { ...on('2026-10-21'), id: 'c', status: 'completed' },
      ];
      render(<GoalListScreen />);
      openGoal();
      for (const said of ['done, Mon, Oct 19', 'skipped, yesterday', 'done, today']) {
        expect(screen.getByLabelText(`${TASK.title}, ${said}`)).toBeTruthy();
      }
      expect(screen.getByText('yesterday')).toBeTruthy();
    });

    // Set to once since, its days before that were still called daily.
    it.each([
      ['daily', 3],
      ['none', 0],
    ])('goes by the newest day for how often it comes back: %s', (repeatFrequency, count) => {
      mockTasks = [
        { ...on('2026-10-20'), id: 'a', repeatFrequency: 'daily' },
        { ...on('2026-10-21'), id: 'b', parentTaskId: 'a', repeatFrequency: 'daily' },
        { ...on('2026-10-22'), id: 'c', parentTaskId: 'b', repeatFrequency },
      ];
      render(<GoalListScreen />);
      openGoal();
      expect(screen.queryAllByText('Daily')).toHaveLength(count);
    });

    it('calls no one-off missed: it moves to today', () => {
      mockTasks = [{ ...on('2026-10-18'), repeatFrequency: 'none' }];
      render(<GoalListScreen />);
      openGoal();
      expect(screen.queryByText('missed')).toBeNull();
    });
  });

  // Once signed, the chosen days were shown nowhere.
  it.each([
    [[2, 4], 'Tue and Thu'],
    [[7], 'Sun'],
    [[1, 3, 5], 'Mon, Wed and Fri'],
  ])('says the weekdays %j on what is still to do', (repeatDays, words) => {
    const weekly = { ...TASK, repeatFrequency: 'weekly', repeatDays };
    mockTasks = [weekly, { ...weekly, id: 't0', status: 'completed' }];
    render(<GoalListScreen />);
    fireEvent.press(screen.getByLabelText(`Open goal ${GOAL.title}`));
    expect(screen.getAllByText(words)).toHaveLength(1);
    expect(screen.getByLabelText(`Answer for ${TASK.title}, ${words}`)).toBeTruthy();
  });

  // Changed from daily to monthly, the page stayed the same to the pixel.
  it.each([
    ['daily', ', Daily'],
    ['weekly', ', Weekly'],
    ['monthly', ', Monthly'],
    ['none', ''],
  ])('says how often a %s task comes back', (repeatFrequency, words) => {
    mockTasks = [{ ...TASK, repeatFrequency }];
    render(<GoalListScreen />);
    fireEvent.press(screen.getByLabelText(`Open goal ${GOAL.title}`));
    expect(screen.getByLabelText(`Answer for ${TASK.title}${words}`)).toBeTruthy();
  });

  // VoiceOver reads a button as one thing: inside the row's, Edit was not there.
  it('keeps Edit out of the row button', () => {
    mockTasks = [TASK];
    render(<GoalListScreen />);
    fireEvent.press(screen.getByLabelText(`Open goal ${GOAL.title}`));
    const row = screen.getByLabelText(`Answer for ${TASK.title}`);
    expect(within(row).queryByLabelText(`Edit ${TASK.title}`)).toBeNull();
    fireEvent.press(screen.getByLabelText(`Edit ${TASK.title}`));
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ params: { kind: 'task', id: 't1', goalId: 'g1' } }),
    );
  });

  // The goals are cached for five minutes, and today isn't.
  describe('a link to a goal the list does not have yet', () => {
    beforeEach(() => {
      mockParams = { goalId: 'g2', taskId: 't2' };
    });

    it('looks once more and opens it', async () => {
      const fresh = { ...GOAL, id: 'g2', title: 'Learn Urdu' };
      mockRefetchGoals.mockImplementation(async () => {
        mockGoals = [GOAL, fresh];
        return { data: mockGoals };
      });
      const { rerender } = render(<GoalListScreen />);
      await act(async () => undefined);
      rerender(<GoalListScreen />);
      expect(mockRefetchGoals).toHaveBeenCalledTimes(1);
      expect(screen.getByText('your goal')).toBeTruthy();
      expect(mockSetParams).not.toHaveBeenCalled();
    });

    it('forgets the link when it is not there either, so the next tap asks again', async () => {
      render(<GoalListScreen />);
      await waitFor(() =>
        expect(mockSetParams).toHaveBeenCalledWith({ goalId: undefined, taskId: undefined }),
      );
      expect(mockRefetchGoals).toHaveBeenCalledTimes(1);
    });
  });

  // The wizard asked for these and nothing ever showed them again.
  describe('what the goal costs, gives and loses', () => {
    const open = (goal: Record<string, unknown>) => {
      mockGoals = [{ ...GOAL, ...goal }];
      render(<GoalListScreen />);
      fireEvent.press(screen.getByLabelText(new RegExp(`^Open goal ${GOAL.title}`)));
    };

    it("shows the ones that were written, under the wizard's words", () => {
      open({ costText: 'sore legs', benefitText: ' ', failureText: null, stakeAmount: 12500 });
      expect(screen.getByText('COST · WHAT IT TAKES')).toBeTruthy();
      expect(screen.getByText('sore legs')).toBeTruthy();
      expect(screen.getByText('You forfeit 12,500 if you quit')).toBeTruthy();
      expect(screen.getByText('A promise to yourself. No money moves.')).toBeTruthy();
      expect(screen.queryByText(/^BENEFIT|^FAILURE/)).toBeNull();
      expect(screen.queryByText('read all of it')).toBeNull();
    });

    // It read as a bill, and no money moves in this app.
    it('writes the cents of a stake in full', () => {
      open({ stakeAmount: 1250.5 });

      expect(screen.getByText('You forfeit 1,250.50 if you quit')).toBeTruthy();
    });

    // Set in the wizard, and found again only in goal edit.
    it('shows the deadline, also when nothing else was written', () => {
      open({ deadline: '2026-12-31T00:00:00.000Z' });
      expect(screen.getByText('DEADLINE')).toBeTruthy();
      expect(screen.getByText('Thu, Dec 31, 2026')).toBeTruthy();
    });

    it('drops the stake once the goal is let go, and keeps the words', () => {
      open({ status: 'archived', costText: 'sore legs', stakeAmount: 50 });
      expect(screen.getByText('sore legs')).toBeTruthy();
      expect(screen.queryByText(/ON THE LINE|forfeit/)).toBeNull();
    });

    it('shows nothing when nothing was written', () => {
      open({ costText: null, stakeAmount: null });
      expect(screen.queryByText(/^COST|^BENEFIT|^FAILURE|ON THE LINE/)).toBeNull();
    });

    it('cuts a long one short and gives the rest, on a paused goal too', () => {
      const long = `${'word '.repeat(60)}the end`;
      open({ status: 'paused', failureText: long });
      expect(screen.queryByText(/the end/)).toBeNull();
      expect(screen.getByText(/^word .*word…$/)).toBeTruthy();
      fireEvent.press(screen.getByRole('button', { name: 'read all of it' }));
      expect(screen.getByText(long)).toBeTruthy();
    });
  });

  // A goal whose only task was done or deleted was a dead end.
  it('adds a task to an active goal, also when it has none', () => {
    render(<GoalListScreen />);
    fireEvent.press(screen.getByLabelText(`Open goal ${GOAL.title}`));
    expect(screen.getByText('no tasks yet.')).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Add a task' }));
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ params: { kind: 'task', id: undefined, goalId: 'g1' } }),
    );
  });

  it('offers no new task on a paused goal', () => {
    mockGoals = [{ ...GOAL, status: 'paused' }];
    render(<GoalListScreen />);
    fireEvent.press(screen.getByLabelText(`Open goal ${GOAL.title}, paused`));
    expect(screen.queryByText('Add a task')).toBeNull();
  });

  it('pulls to refresh the goal and its tasks, and spins only for that', async () => {
    let done!: () => void;
    mockRefetchTasks.mockReturnValueOnce(new Promise<void>((r) => (done = r)));
    render(<GoalListScreen />);
    fireEvent.press(screen.getByLabelText(`Open goal ${GOAL.title}`));
    const control = () => screen.UNSAFE_getByType(FlatList).props.refreshControl.props;
    expect(control().refreshing).toBe(false);
    act(() => void control().onRefresh());
    expect(control().refreshing).toBe(true);
    await act(async () => done());
    expect(control().refreshing).toBe(false);
    expect(mockRefetchTasks).toHaveBeenCalledTimes(1);
    expect(mockRefetchGoals).toHaveBeenCalledTimes(1);
  });

  it.each([[[GOAL]], [[]]])('pulls to refresh the goals list, also an empty one', async (goals) => {
    mockGoals = goals;
    mockRefetchTasks.mockClear();
    let done!: (v: object) => void;
    mockRefetchGoals.mockReturnValueOnce(new Promise((r) => (done = r)));
    render(<GoalListScreen />);
    const control = () => screen.UNSAFE_getByType(FlatList).props.refreshControl.props;
    act(() => void control().onRefresh());
    expect(control().refreshing).toBe(true);
    await act(async () => done({}));
    expect(control().refreshing).toBe(false);
    expect(mockRefetchTasks).not.toHaveBeenCalled();
  });

  // 255 characters of it filled the page and could not be scrolled away.
  it('scrolls the title with the tasks', () => {
    render(<GoalListScreen />);
    fireEvent.press(screen.getByLabelText(`Open goal ${GOAL.title}`));
    expect(within(screen.UNSAFE_getByType(FlatList)).getByText(GOAL.title)).toBeTruthy();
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
      mockTasks = [
        { ...TASK, id: 't0', dueOn: '2026-10-18', status: 'skipped' },
        { ...TASK, dueOn: '2026-10-19' },
      ];
      render(<GoalListScreen />);

      const titles = screen.getAllByText(/Run a half marathon|Learn Urdu/).map(
        (n) => n.props.children,
      );
      expect(titles).toEqual(['Run a half marathon', 'Learn Urdu']);

      fireEvent.press(screen.getByLabelText('Open goal Learn Urdu, paused'));
      expect(screen.getByText('Paused')).toBeTruthy();
      // Only its history: tomorrow's copy, without a day, read as a duplicate.
      expect(screen.getAllByText(TASK.title)).toHaveLength(1);
      expect(screen.getByText('skipped')).toBeTruthy();
      expect(screen.queryByText('pause this goal')).toBeNull();

      fireEvent.press(screen.getByText('Resume this goal'));
      expect(mockSetStatus).toHaveBeenCalledWith('g0', 'active');
    });

    it('does not ask about, or call missing, the task it is not listing', () => {
      mockGoals = [{ ...GOAL, status: 'paused' }];
      mockTasks = [TASK];
      mockParams = { goalId: GOAL.id, taskId: TASK.id };
      render(<GoalListScreen />);
      expect(screen.getByText('Paused')).toBeTruthy();
      expect(screen.queryByText(`Did you do it: ${TASK.title}`)).toBeNull();
      expect(mockSetParams).toHaveBeenCalledWith({ goalId: undefined, taskId: undefined });
      expect(screen.queryByText('no tasks yet.')).toBeNull();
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
