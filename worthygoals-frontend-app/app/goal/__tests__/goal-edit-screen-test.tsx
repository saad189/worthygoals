/**
 * Goals and tasks had no edit or delete anywhere in the app. Guards the save
 * path for both kinds and that an empty name is caught before the request.
 */
import React from 'react';
import { Alert, Keyboard } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { format } from 'date-fns';

import { goalsApiService } from '@/services/goals.service';
import { queryClient } from '@/core/queryClient';
import { tasksService } from '@/services/tasks.service';
import GoalEditScreen from '../goal-edit-screen';

let mockParams: Record<string, string> = {};

jest.mock('@/hooks/useToastNotification', () => ({
  useToast: () => ({ showErrorMessage: jest.fn() }),
}));
jest.mock('expo-router', () => ({
  router: { back: jest.fn() },
  useLocalSearchParams: () => mockParams,
  useNavigation: () => ({ isFocused: () => true }),
}));
// goal-edit-back-test has the way back, on real navigation.
jest.mock('@react-navigation/native', () => ({ usePreventRemove: () => undefined }));
const GOAL = { id: 'g1', title: 'Run a 5k', description: '' };
let mockGoals: Array<Record<string, unknown>> = [];
jest.mock('@/hooks/useGoals', () => ({ useGoals: () => ({ goals: mockGoals }) }));
const mockResolveMentorId = jest.fn();
jest.mock('@/hooks/useMentors', () => ({
  useMentors: () => ({
    mentors: [
      { id: 1, slug: 'marcus' },
      { id: 2, slug: 'lyra' },
    ],
    resolveMentorId: (slug: string) => mockResolveMentorId(slug),
  }),
}));
jest.mock('@react-native-community/datetimepicker', () => () => null);
const TASKS = [
  { id: 't1', goalId: 'g1', title: 'Run 5k today', repeatFrequency: 'none', status: 'pending' },
  { id: 't2', goalId: 'g1', title: 'Stretch', repeatFrequency: 'daily', status: 'pending' },
];
let mockTasks: Array<Record<string, unknown>> = [];
jest.mock('@/hooks/useTasks', () => ({ useTasks: () => ({ tasks: mockTasks }) }));
jest.mock('@/services/goals.service', () => ({
  goalsApiService: { update: jest.fn().mockResolvedValue({}), remove: jest.fn() },
}));
jest.mock('@/services/tasks.service', () => ({
  tasksService: {
    list: jest.fn(),
    create: jest.fn().mockResolvedValue({}),
    update: jest.fn().mockResolvedValue({}),
    remove: jest.fn(),
  },
}));
jest.mock('@/core/queryClient', () => ({
  queryClient: { invalidateQueries: jest.fn().mockResolvedValue(undefined) },
}));

const press = (label: string | RegExp) =>
  act(async () => {
    fireEvent.press(screen.getByText(label));
  });

describe('GoalEditScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGoals = [GOAL];
    mockTasks = TASKS;
  });

  it('saves a smaller task and goes back', async () => {
    mockParams = { kind: 'task', id: 't1', goalId: 'g1' };
    render(<GoalEditScreen />);
    fireEvent.changeText(screen.getByDisplayValue('Run 5k today'), '  Walk 1k today ');
    await press('Save');

    expect(tasksService.update).toHaveBeenCalledWith('t1', { title: 'Walk 1k today' });
    expect(router.back).toHaveBeenCalled();
  });

  it('renames a goal', async () => {
    mockParams = { kind: 'goal', id: 'g1' };
    render(<GoalEditScreen />);
    fireEvent.changeText(screen.getByDisplayValue('Run a 5k'), 'Run a 10k');
    await press('Save');

    expect(goalsApiService.update).toHaveBeenCalledWith('g1', { title: 'Run a 10k' });
  });

  it('refuses an empty name without calling the API', async () => {
    mockParams = { kind: 'goal', id: 'g1' };
    render(<GoalEditScreen />);
    fireEvent.changeText(screen.getByDisplayValue('Run a 5k'), '   ');
    await press('Save');

    expect(goalsApiService.update).not.toHaveBeenCalled();
    expect(screen.getByText('Give the goal a name first.')).toBeTruthy();
  });

  const deleteAndConfirm = async (): Promise<string | undefined> => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await press(/^Delete this/);
    const [, message, buttons] = alert.mock.calls[0];
    await act(async () => buttons?.find((b) => b.text === 'Delete')?.onPress?.());
    alert.mockRestore();
    return message;
  };
  const refreshed = () =>
    (queryClient.invalidateQueries as jest.Mock).mock.calls.map(([f]) => f.queryKey[0]).sort();
  const EVERY_VIEW = ['board', 'dashboard', 'goals', 'tasks', 'weekly-review'];

  it.each([
    ['goal', 'g1'],
    ['task', 't1'],
  ])('refreshes every view of the %s after a save and after a delete', async (kind, id) => {
    mockParams = { kind, id, goalId: 'g1' };
    render(<GoalEditScreen />);
    await press('Save');
    expect(refreshed()).toEqual(EVERY_VIEW);

    (queryClient.invalidateQueries as jest.Mock).mockClear();
    render(<GoalEditScreen />);
    await deleteAndConfirm();
    expect(refreshed()).toEqual(EVERY_VIEW);
  });

  it.each(['weekly-review', 'board'])('does not hold up Save on a slow %s', async (slow) => {
    (queryClient.invalidateQueries as jest.Mock).mockImplementation(({ queryKey }) =>
      queryKey[0] === slow ? new Promise(() => undefined) : Promise.resolve(),
    );
    mockParams = { kind: 'goal', id: 'g1' };
    render(<GoalEditScreen />);
    await press('Save');
    expect(router.back).toHaveBeenCalled();
  });

  it('says the habit stays when one repeating task is deleted', async () => {
    mockParams = { kind: 'task', id: 't2', goalId: 'g1' };
    render(<GoalEditScreen />);
    expect(await deleteAndConfirm()).toBe(
      'Only this one goes, and it can’t be undone. The habit itself stays as it is.',
    );
  });

  // The server ends a habit that was set to once, and its missed days with it.
  it.each([
    ['a missed day before it', {}, [], 'The habit ends here, and the unanswered days right before it go too. '],
    ['today still open before it', { dueOn: '2999-01-01' }, [], 'The habit ends here. '],
    ['an answered day before it', { status: 'completed' }, [], 'The habit ends here. '],
    ['only a one-off before it', { repeatFrequency: 'none' }, [], ''],
    ['its retry after it', {}, [{ id: 't3', parentTaskId: 't1', status: 'pending' }], ''],
  ])('deleting a habit set to once, with %s', async (_, before, after, warning) => {
    mockTasks = [
      { ...TASKS[0], parentTaskId: 't2' },
      { ...TASKS[1], dueOn: '2026-10-02', ...before },
      ...after,
    ];
    mockParams = { kind: 'task', id: 't1', goalId: 'g1' };
    render(<GoalEditScreen />);
    expect(await deleteAndConfirm()).toBe(`${warning}This can’t be undone.`);
  });

  describe('how often a task repeats', () => {
    const open = (more: Record<string, unknown> = {}) => {
      mockTasks = [{ ...TASKS[1], ...more }];
      mockParams = { kind: 'task', id: 't2', goalId: 'g1' };
      return render(<GoalEditScreen />);
    };
    const tap = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
    const chosen = () =>
      screen
        .getAllByRole('button', { selected: true })
        .map((b) => b.props.accessibilityLabel as string);
    const sent = () => (tasksService.update as jest.Mock).mock.calls[0][1];

    it('opens on what it is, and sends what it becomes', async () => {
      open({ repeatFrequency: 'weekly', repeatDays: [2, 4] });
      expect(chosen()).toEqual(['Weekly', 'Tuesday', 'Thursday']);
      expect(screen.getByText('Days you’ve already answered stay as they were.')).toBeTruthy();
      expect(screen.queryByText(/^Starts/)).toBeNull();
      tap('Once');
      expect(screen.getByText(/^Nothing comes after this one\. /)).toBeTruthy();
      tap('Weekly');
      tap('Monday');
      tap('Thursday');
      await press('Save');
      expect(sent()).toEqual({ repeatFrequency: 'weekly', repeatDays: [1, 2] });
    });

    // 2999-01-04 is a Friday, and never over.
    it('opens a weekly one without days on the day it is due', async () => {
      open({ repeatFrequency: 'weekly', repeatDays: null, dueOn: '2999-01-04' });
      expect(chosen()).toEqual(['Weekly', 'Friday']);
      tap('Daily');
      tap('Weekly');
      await press('Save');
      expect(sent()).toEqual({});
    });

    it('sends nothing for a daily one put on all seven days', async () => {
      open({ dueOn: '2999-01-04' });
      tap('Weekly');
      ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Saturday', 'Sunday'].forEach(tap);
      await press('Save');
      expect(sent()).toEqual({});
    });

    it('is not offered on a missed day, but is on a one-off left over', () => {
      open({ dueOn: '2026-10-02' });
      expect(screen.queryByText('HOW OFTEN')).toBeNull();
      screen.unmount();
      open({ dueOn: '2026-10-02', repeatFrequency: 'none' });
      expect(chosen()).toEqual(['Once']);
    });

    it('shows what it is for a task that arrives after the screen opened', () => {
      const { rerender } = open({ id: 'other' });
      mockTasks = TASKS;
      rerender(<GoalEditScreen />);
      expect(chosen()).toEqual(['Daily']);
    });

    it('is not offered on an answered one, nor sent when it was answered meanwhile', async () => {
      const { rerender } = open();
      tap('Once');
      mockTasks = [{ ...TASKS[1], status: 'completed' }];
      rerender(<GoalEditScreen />);
      expect(screen.queryByText('HOW OFTEN')).toBeNull();
      await press('Save');
      expect(sent()).toEqual({});
    });

    it('says why when the server knows it is answered, and looks again', async () => {
      (tasksService.update as jest.Mock).mockRejectedValueOnce({ response: { status: 409 } });
      open();
      tap('Once');
      await press('Save');
      expect(
        screen.getByText(
          'You’ve already answered this one, so how often it repeats can’t change here.',
        ),
      ).toBeTruthy();
      expect(refreshed()).toEqual(['dashboard', 'tasks']);
    });
  });

  describe('the rest of a goal', () => {
    const DEAL = {
      ...GOAL,
      costText: 'sore legs',
      benefitText: 'energy back',
      failureText: null,
      // What the server returns: read as an instant it is June 13 in New York.
      deadline: '2027-06-14T00:00:00.000Z',
      mentorId: 1,
      pushLevel: 2,
    };
    beforeEach(() => {
      mockGoals = [DEAL];
      mockParams = { kind: 'goal', id: 'g1' };
      mockResolveMentorId.mockResolvedValue(2);
    });
    const sent = () => (goalsApiService.update as jest.Mock).mock.calls[0][1];

    it('sends only what changed: cleared, removed and rewritten', async () => {
      render(<GoalEditScreen />);
      expect(screen.getByText(/14.*2027/)).toBeTruthy();
      fireEvent.changeText(screen.getByLabelText('COST · WHAT IT TAKES'), ' ');
      fireEvent.changeText(screen.getByLabelText("FAILURE · WHAT'S LOST"), 'another year');
      await press('Remove the deadline');
      expect(screen.getByText('Tap to pick a date')).toBeTruthy();
      await press('Save');
      expect(sent()).toEqual({ costText: '', failureText: 'another year', deadline: null });
    });

    // A goal opened before the list loaded used to leave every field empty.
    it('shows a goal that arrives after the screen opened', async () => {
      mockGoals = [];
      const { rerender } = render(<GoalEditScreen />);
      mockGoals = [DEAL];
      rerender(<GoalEditScreen />);
      expect(screen.getByDisplayValue('sore legs')).toBeTruthy();
      await press('Save');
      expect(sent()).toEqual({});
    });

    // The picker shows nothing before today, but OK kept the day that had gone by.
    it('moves a deadline that has passed to the day the picker shows', async () => {
      mockGoals = [{ ...DEAL, deadline: '2020-01-01T00:00:00.000Z' }];
      render(<GoalEditScreen />);
      fireEvent.press(screen.getByRole('button', { name: 'Deadline' }));
      await press('OK');
      await press('Save');
      expect(sent()).toEqual({ deadline: format(new Date(), 'yyyy-MM-dd') });
    });

    it('changes the mentor, but not to one it could not confirm', async () => {
      render(<GoalEditScreen />);
      expect(screen.getByRole('button', { selected: true }).props.accessibilityLabel).toMatch(
        /^Marcus/,
      );
      mockResolveMentorId.mockResolvedValueOnce(null);
      fireEvent.press(screen.getByLabelText('Lyra, the steady one'));
      await press('Save');
      expect(goalsApiService.update).not.toHaveBeenCalled();
      expect(screen.getByText(/couldn't confirm Lyra/)).toBeTruthy();

      await press('Save');
      expect(sent()).toEqual({ mentorId: 2 });
    });

    it('reads the deadline out, not only its label', () => {
      render(<GoalEditScreen />);
      expect(
        screen.getByRole('button', { name: 'Deadline' }).props.accessibilityValue.text,
      ).toMatch(/14.*2027/);
    });

    // The wizard asked for it, the goal page showed it, and nothing changed it.
    describe('the stake', () => {
      const field = () => screen.queryByLabelText(/^Amount you forfeit if you quit/);
      const toggle = () => fireEvent.press(screen.getByText('Put something on the line'));
      const staked = (more = {}) => {
        mockGoals = [{ ...DEAL, stakeAmount: 50, ...more }];
        render(<GoalEditScreen />);
      };

      it('is changed', async () => {
        staked();
        expect(field()?.props).toMatchObject({ value: '50' });
        fireEvent.changeText(field()!, '80');
        await press('Save');
        expect(sent()).toEqual({ stakeAmount: 80 });
      });

      it('shows cents in full', () => {
        staked({ stakeAmount: 1250.5 });
        expect(field()?.props.value).toBe('1250.50');
      });

      it('puts the keypad away when refused, so Save stays in sight', async () => {
        const dismiss = jest.spyOn(Keyboard, 'dismiss');
        staked();
        fireEvent.changeText(field()!, '');
        expect(dismiss).not.toHaveBeenCalled();
        await press('Save');
        expect(dismiss).toHaveBeenCalledTimes(1);
        dismiss.mockRestore();
      });

      it('is removed when switched off', async () => {
        staked();
        toggle();
        await press('Save');
        expect(sent()).toEqual({ stakeAmount: null });
      });

      // It was removed without a word.
      it.each([
        ['', 'Put in an amount, or switch it off.'],
        ['0', 'Put in an amount, or switch it off.'],
        ['100000000', 'Too much. Keep it under 100 million.'],
      ])('is not saved as "%s", and all that was typed stays', async (typed, why) => {
        staked();
        fireEvent.changeText(screen.getByLabelText('COST · WHAT IT TAKES'), 'early nights');
        fireEvent.changeText(field()!, typed);
        await press('Save');
        expect(goalsApiService.update).not.toHaveBeenCalled();
        expect(screen.getAllByText(why)).toHaveLength(2); // by the field and by Save
        expect(field()?.props.accessibilityLabel).toContain(why);

        fireEvent.changeText(field()!, '80');
        expect(screen.queryByText(why)).toBeNull();
        await press('Save');
        expect(sent()).toEqual({ costText: 'early nights', stakeAmount: 80 });
      });

      // An Arabic or Persian keypad types these. They read as no number at all,
      // so changing the amount removed it.
      it.each(['\u0668\u0660', '\u06f8\u06f0', ' 80\u200f'])('is changed when typed as %s', async (typed) => {
        staked();
        fireEvent.changeText(field()!, typed);
        expect(field()?.props.value).toBe('80');
        await press('Save');
        expect(sent()).toEqual({ stakeAmount: 80 });
      });

      it('is added to a goal that had none', async () => {
        staked({ stakeAmount: undefined });
        expect(field()).toBeNull();
        toggle();
        fireEvent.changeText(field()!, '20');
        await press('Save');
        expect(sent()).toEqual({ stakeAmount: 20 });
      });

      it('is left as it is on a goal they let go', async () => {
        staked({ status: 'archived' });
        expect(screen.queryByText('Put something on the line')).toBeNull();
        await press('Save');
        expect(sent()).toEqual({});
      });
    });

    it('keeps BACK in its place, but dead, while saving', async () => {
      let done!: (v: unknown) => void;
      (goalsApiService.update as jest.Mock).mockReturnValueOnce(new Promise((r) => (done = r)));
      render(<GoalEditScreen />);
      await press('Save');
      fireEvent.press(screen.getByRole('button', { name: 'Go back' }));
      expect(router.back).not.toHaveBeenCalled();
      await act(async () => done({}));
    });

    // Tapped while saving, it looked chosen and was never sent.
    it('takes no changes while it is saving', async () => {
      let done!: (v: unknown) => void;
      (goalsApiService.update as jest.Mock).mockReturnValueOnce(new Promise((r) => (done = r)));
      render(<GoalEditScreen />);
      await press('Save');
      fireEvent.press(screen.getByLabelText('Lyra, the steady one'));
      expect(screen.queryByRole('button', { name: /^Lyra/, selected: true })).toBeNull();
      await act(async () => done({}));
    });

    it('says how hard the mentor pushes and puts it back to normal', async () => {
      render(<GoalEditScreen />);
      expect(screen.getByText(/It's at 2 of 3/)).toBeTruthy();
      await press('Ease off');
      expect(screen.getByText('Back to normal once you save.')).toBeTruthy();
      await press('Save');
      expect(sent()).toEqual({ pushLevel: 0 });
    });

    it('offers no ease off at the normal level', () => {
      mockGoals = [{ ...DEAL, pushLevel: 0 }];
      render(<GoalEditScreen />);
      expect(screen.queryByText('Ease off')).toBeNull();
    });
  });

  describe('adding a task', () => {
    beforeEach(() => {
      mockParams = { kind: 'task', goalId: 'g1' };
    });

    it('creates it for the goal, with how often, and refreshes every view', async () => {
      render(<GoalEditScreen />);
      expect(screen.queryByText(/^Delete/)).toBeNull();
      await press('Add it'); // no name yet
      expect(tasksService.create).not.toHaveBeenCalled();

      fireEvent.changeText(screen.getByLabelText('The task'), ' Stretch ');
      fireEvent.press(screen.getByRole('button', { name: 'Weekly' }));
      await press('Add it');
      expect(tasksService.create).toHaveBeenCalledWith({
        goalId: 'g1',
        title: 'Stretch',
        description: undefined,
        repeatFrequency: 'weekly',
        repeatDays: [new Date().getDay() || 7],
      });
      expect(refreshed()).toEqual(EVERY_VIEW);
      expect(router.back).toHaveBeenCalled();
    });

    it('keeps what was typed when it could not be saved', async () => {
      (tasksService.create as jest.Mock).mockRejectedValueOnce(new Error('No connection'));
      render(<GoalEditScreen />);
      fireEvent.changeText(screen.getByLabelText('The task'), 'Stretch');
      await press('Add it');
      expect(screen.getByText('No connection')).toBeTruthy();
      expect(screen.getByDisplayValue('Stretch')).toBeTruthy();
      expect(router.back).not.toHaveBeenCalled();
    });

    // The server had saved it before the request timed out: a second try made two.
    it.each([
      ['is there', { id: 't9' }, 1],
      ['is not there', { id: 't9', repeatFrequency: 'daily' }, 2],
      ['is on other days', { id: 't9', repeatDays: [2] }, 2],
      ['is an older one', { id: 't2' }, 2],
    ])('looks before adding it again: it %s', async (_what, found, tries) => {
      (tasksService.create as jest.Mock).mockRejectedValueOnce(new Error('No connection'));
      (tasksService.list as jest.Mock).mockResolvedValue([
        { title: 'Stretch', description: null, repeatFrequency: 'none', ...found },
      ]);
      render(<GoalEditScreen />);
      fireEvent.changeText(screen.getByLabelText('The task'), 'Stretch');
      await press('Add it');
      expect(tasksService.list).not.toHaveBeenCalled();
      expect(refreshed()).toEqual(['dashboard', 'tasks']);
      await press('Add it');
      expect(tasksService.create).toHaveBeenCalledTimes(tries);
      expect(router.back).toHaveBeenCalledTimes(1);
    });

    it('says a refused save in words, not as a status code', async () => {
      (tasksService.create as jest.Mock).mockRejectedValueOnce(
        Object.assign(new Error('Request failed with status code 409'), { response: { status: 409 } }),
      );
      render(<GoalEditScreen />);
      fireEvent.changeText(screen.getByLabelText('The task'), 'Stretch');
      await press('Add it');
      expect(screen.getByText("Couldn't save. Try again.")).toBeTruthy();
    });
  });
});
