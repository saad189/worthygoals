/** "Not today": the user's reason in their own words, the goal's cost and reward beside it, and an earlier day's task. */
import React from 'react';
import { act, configure, fireEvent, render, screen } from '@testing-library/react-native';

import ExplanationSheet, { ExplanationSheetHandle } from '../ExplanationSheet';

// Drawn without being opened: a closed sheet is hidden from VoiceOver.
configure({ defaultIncludeHiddenElements: true });

const mockExpand = jest.fn();
const mockClose = jest.fn();
const mockScrollToEnd = jest.fn();
jest.mock('@gorhom/bottom-sheet', () => {
  const R = require('react');
  const { ScrollView, TextInput } = require('react-native');
  return {
    __esModule: true,
    default: R.forwardRef(({ children }: { children: unknown }, ref: unknown) => {
      R.useImperativeHandle(ref, () => ({ expand: mockExpand, close: mockClose }));
      return children;
    }),
    BottomSheetScrollView: R.forwardRef((props: object, ref: unknown) => {
      R.useImperativeHandle(ref, () => ({ scrollTo: jest.fn(), scrollToEnd: mockScrollToEnd }));
      return R.createElement(ScrollView, { ...props, testID: 'scroll' });
    }),
    BottomSheetBackdrop: () => null,
    BottomSheetTextInput: TextInput,
  };
});

type Props = React.ComponentProps<typeof ExplanationSheet>;
const show = (props: Partial<Props> = {}) => {
  const ref = React.createRef<ExplanationSheetHandle>();
  const onSubmit = jest.fn();
  const onClose = jest.fn();
  const sheet = (more: Partial<Props> = {}) => (
    <ExplanationSheet
      ref={ref}
      taskTitle="Run"
      personalityId="marcus"
      submitting={false}
      onSubmit={onSubmit}
      onClose={onClose}
      {...props}
      {...more}
    />
  );
  const { rerender } = render(sheet());
  return { ref, onSubmit, onClose, update: (more: Partial<Props>) => rerender(sheet(more)) };
};
const pick = (reason: string) => fireEvent.press(screen.getByRole('button', { name: reason }));
const note = () => screen.queryByLabelText('Tell me why, optional');
const write = (text: string) => fireEvent.changeText(note()!, text);
const tap = (label: string) => fireEvent.press(screen.getByText(label));

beforeEach(() => jest.clearAllMocks());

describe('the note', () => {
  it('comes with a reason, up to the server limit, and is optional', () => {
    const { onSubmit } = show();
    expect(note()).toBeNull();
    expect(screen.getByText('no shortcuts here · pick one')).toBeTruthy();

    pick('Forgot');
    expect(note()?.props.maxLength).toBe(2000);
    expect(screen.queryByText(/pick one/)).toBeNull();

    write('   ');
    tap("That's the truth");
    expect(onSubmit.mock.calls[0][0].freeText).toBeUndefined();
  });

  it('goes with the plain answer', () => {
    const { onSubmit } = show();
    pick('Forgot');
    write(' Phone died. ');
    tap("That's the truth");
    expect(onSubmit).toHaveBeenCalledWith(
      { reason: 'forgot', freeText: 'Phone died.', personalityId: 'marcus' },
      false,
    );
  });

  it('is gone the next time the sheet opens', () => {
    const { ref } = show();
    pick('Forgot');
    write('Phone died.');
    act(() => ref.current?.open());
    pick('Forgot');
    expect(note()?.props.value).toBe('');
  });
});

// The note is scrolled into view; what comes after it is read from its top.
it('starts the reaction and the resources at the top', () => {
  const laidOut = () => fireEvent(screen.getByTestId('scroll'), 'contentSizeChange', 390, 900);
  const { update } = show();
  pick('Forgot');
  laidOut();
  expect(mockScrollToEnd).toHaveBeenCalledTimes(1);

  tap("That's the truth");
  update({ mentorReaction: 'Tomorrow, then.' });
  laidOut();
  update({ mentorReaction: 'Resources.', safetyFlag: true });
  laidOut();
  expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
});

// A link to the next task, opened over the last one's reaction: its question is
// drawn before open() has run, with the old reason still picked.
it('starts the next question at its top', () => {
  const { update } = show();
  pick('Forgot');
  tap("That's the truth");
  update({ recorded: true, mentorReaction: 'Tomorrow, then.' });
  update({ taskTitle: 'Stretch' });
  fireEvent(screen.getByTestId('scroll'), 'contentSizeChange', 390, 900);
  expect(mockScrollToEnd).not.toHaveBeenCalled();
});

describe('"I\'m not okay"', () => {
  it('shows the resources, sends nothing and gives the half-written answer back', () => {
    const { onSubmit, onClose } = show();
    pick('Forgot');
    write('Phone died.');
    tap("I'm not okay");
    expect(screen.getByText(/Call or text 988/)).toBeTruthy();
    expect(screen.queryByText('Which one is it?')).toBeNull();

    tap('Back');
    expect(note()?.props.value).toBe('Phone died.');
    expect(screen.getByRole('button', { name: 'Forgot' }).props.accessibilityState.selected).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  // The answer is on its way: there is nothing to go back to, and neither its
  // arrival nor the seriousness check may take the resources down.
  it('stays up while an answer already sent comes back', () => {
    const { ref, onClose, update } = show();
    pick('Chose not to');
    tap("That's the truth");
    update({ submitting: true });
    tap("I'm not okay");
    update({ recorded: true, mentorReaction: 'Tomorrow, then.' });
    act(() => ref.current?.close(true));
    expect(mockClose).not.toHaveBeenCalled();
    expect(screen.getByText(/Call or text 988/)).toBeTruthy();
    expect(screen.queryByText(/Do you actually want this|Tomorrow, then/)).toBeNull();
    tap('Close');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('is gone the next time the sheet opens', () => {
    const { ref } = show();
    tap("I'm not okay");
    act(() => ref.current?.open());
    expect(screen.getByText('Which one is it?')).toBeTruthy();
  });
});

// It can be swiped away before the server has read the note.
it('comes back up with the resources', () => {
  const { update } = show();
  pick('Chose not to');
  write("can't go on");
  tap("That's the truth");
  expect(mockExpand).not.toHaveBeenCalled();

  update({ safetyFlag: true, mentorReaction: 'Resources.' });
  expect(mockExpand).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Call or text 988/)).toBeTruthy();
});

describe("the goal in the user's words", () => {
  const words = { costText: 'sore legs', benefitText: 'energy back' };

  it('is shown when there is any', () => {
    const { update } = show(words);
    expect(screen.getByText('What it takes: sore legs')).toBeTruthy();
    expect(screen.getByText('Why it matters: energy back')).toBeTruthy();

    update({ costText: undefined, benefitText: ' ' });
    expect(screen.queryByText(/What it takes|Why it matters/)).toBeNull();
  });

  it.each([{ mentorReaction: 'Tomorrow, then.' }, { safetyFlag: true }])(
    'stays out of %j',
    (state) => {
      show({ ...words, ...state });
      expect(screen.queryByText(/sore legs|energy back/)).toBeNull();
    },
  );
});

describe('a task from an earlier day', () => {
  // Monday Oct 19, 2026, just after midnight.
  beforeEach(() => jest.useFakeTimers({ now: new Date(2026, 9, 19, 0, 30) }));
  afterEach(() => jest.useRealTimers());

  it('is not called today, nor put on tomorrow', () => {
    show({ taskDay: '2026-10-18' });
    expect(screen.getByText('RUN · NOT ON OCT 18')).toBeTruthy();
    expect(screen.queryByText(/tomorrow/)).toBeNull();
  });

  // "It's back tomorrow" was said of a weekly task too.
  it('is not put on tomorrow when it is back some later day', () => {
    show({ taskDay: '2026-10-19', notTomorrow: true });
    expect(screen.queryByText(/tomorrow/)).toBeNull();
    // Read out as well: the button's name is only its first line.
    expect(screen.getByLabelText('Forgot').props.accessibilityHint).toBe('It happens. Light ribbing.');
    expect(screen.getByText(/NOT TODAY/)).toBeTruthy();
  });

  // "Do you actually want this?" and "Push harder", of a habit with no day left.
  it('asks nothing more about a habit that is over', () => {
    const { onSubmit } = show({ taskDay: '2026-10-18', ended: true });
    pick('Chose not to');
    tap("That's the truth");
    expect(onSubmit).toHaveBeenCalledWith(expect.anything(), false);
  });

  it("keeps today's words for today's task", () => {
    show({ taskDay: '2026-10-19' });
    expect(screen.getByText('RUN · NOT TODAY')).toBeTruthy();
    expect(screen.getAllByText(/tomorrow/)).toHaveLength(2);
  });

  it("is not this week's third miss when it was last Sunday's", () => {
    const { onSubmit } = show({ taskDay: '2026-10-18', missCountThisWeek: 2 });
    pick('Forgot');
    tap("That's the truth");
    expect(screen.queryByText('3RD MISS THIS WEEK')).toBeNull();
    expect(onSubmit).toHaveBeenCalled();
  });
});
