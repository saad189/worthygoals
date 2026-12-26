/** "Not today": the user's reason in their own words, the goal's cost and reward beside it, and an earlier day's task. */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import ExplanationSheet, { ExplanationSheetHandle } from '../ExplanationSheet';

const mockExpand = jest.fn();
const mockScrollToEnd = jest.fn();
jest.mock('@gorhom/bottom-sheet', () => {
  const R = require('react');
  const { ScrollView, TextInput } = require('react-native');
  return {
    __esModule: true,
    default: R.forwardRef(({ children }: { children: unknown }, ref: unknown) => {
      R.useImperativeHandle(ref, () => ({ expand: mockExpand, close: jest.fn() }));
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
  const sheet = (more: Partial<Props> = {}) => (
    <ExplanationSheet
      ref={ref}
      taskTitle="Run"
      personalityId="marcus"
      submitting={false}
      onSubmit={onSubmit}
      onClose={jest.fn()}
      {...props}
      {...more}
    />
  );
  const { rerender } = render(sheet());
  return { ref, onSubmit, update: (more: Partial<Props>) => rerender(sheet(more)) };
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
    expect(onSubmit).toHaveBeenCalledWith({
      reason: 'forgot',
      freeText: 'Phone died.',
      personalityId: 'marcus',
    });
  });

  it.each(['I want it. Push harder.', 'Pause this goal', 'Let it go'])(
    'goes with "%s"',
    (out) => {
      const { onSubmit } = show();
      pick('Chose not to');
      write('Too tired of it.');
      tap("That's the truth");
      tap(out);
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'chose_not_to', freeText: 'Too tired of it.' }),
      );
    },
  );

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

// Pause and Let it go close the sheet before the server has read the note.
it.each(['Pause this goal', 'Let it go'])('comes back up with the resources after "%s"', (out) => {
  const { update } = show();
  pick('Chose not to');
  write("can't go on");
  tap("That's the truth");
  tap(out);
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
    expect(screen.getByText(/NOT TODAY/)).toBeTruthy();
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
