/** Dec 26 QA on the "Done." sheet: mood boxes, "LOGGED" before saving, an unnamed field. */
import React from 'react';
import { act, configure, fireEvent, render, screen } from '@testing-library/react-native';

import CompletionSheet, { CompletionSheetHandle } from '../CompletionSheet';

// Drawn without being opened: a closed sheet is hidden from VoiceOver.
configure({ defaultIncludeHiddenElements: true });

// The sheet's animations outlive a test; only what's drawn inside it matters here.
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

const show = () =>
  render(<CompletionSheet taskTitle="Run" submitting={false} onSubmit={jest.fn()} onClose={jest.fn()} />);

it('does not say a task is logged before it is', () => {
  show();
  expect(screen.getByText('RUN')).toBeTruthy();
  expect(screen.queryByText(/LOGGED/)).toBeNull();
});

it('still says what the reflection field is once it is filled', () => {
  show();
  fireEvent.changeText(screen.getByLabelText('Reflection, optional'), 'Tired, but done.');
  expect(screen.getByLabelText('Reflection, optional').props.value).toBe('Tired, but done.');
});

it('names each mood once', () => {
  show();
  for (const mood of ['Tough', 'Okay', 'Good', 'Great']) {
    expect(screen.getAllByLabelText(new RegExp(mood))).toHaveLength(1);
  }
});

// A ScrollView in the sheet's plain view never scrolled: on a small phone the
// button was under the tab bar, and the keyboard covered the field.
it('scrolls, and keeps the field in view while writing', () => {
  show();
  const scroll = () => screen.getByTestId('scroll');
  const laidOut = () => fireEvent(scroll(), 'layout', { nativeEvent: { layout: { height: 300 } } });
  laidOut();
  expect(mockScrollToEnd).not.toHaveBeenCalled();
  fireEvent(screen.getByLabelText('Reflection, optional'), 'focus');
  laidOut();
  expect(mockScrollToEnd).toHaveBeenCalledTimes(1);

  // The resources are read from their top.
  fireEvent.press(screen.getByText("I'm not okay"));
  laidOut();
  expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
});

// A field that goes while it has the keyboard never says it lost it, and a link
// to the next task opened "Done." scrolled down.
it('starts the next form at its top', () => {
  const sheet = (mentorReaction?: string) => (
    <CompletionSheet submitting={false} mentorReaction={mentorReaction} onSubmit={jest.fn()} onClose={jest.fn()} />
  );
  const { rerender } = render(sheet());
  fireEvent(screen.getByLabelText('Reflection, optional'), 'focus');
  rerender(sheet('Good.'));
  rerender(sheet());
  mockScrollToEnd.mockClear();
  fireEvent(screen.getByTestId('scroll'), 'contentSizeChange', 390, 900);
  expect(mockScrollToEnd).not.toHaveBeenCalled();
});

// An answer with no reaction closes the sheet, and took the resources with it.
it('keeps the resources they asked for when the answer goes through', () => {
  const ref = React.createRef<CompletionSheetHandle>();
  render(<CompletionSheet ref={ref} submitting onSubmit={jest.fn()} onClose={jest.fn()} />);
  fireEvent.press(screen.getByText("I'm not okay"));
  mockClose.mockClear();
  act(() => ref.current?.close(true));
  expect(mockClose).not.toHaveBeenCalled();
  expect(screen.getByText(/Call or text 988/)).toBeTruthy();
  act(() => ref.current?.close());
  expect(mockClose).toHaveBeenCalledTimes(1);
});

// They gave way to the mentor's reaction, or the form, on their way down.
it('keeps the resources on screen while it closes', () => {
  const ref = React.createRef<CompletionSheetHandle>();
  const sheet = (mentorReaction?: string) => (
    <CompletionSheet
      ref={ref}
      submitting={!mentorReaction}
      mentorReaction={mentorReaction}
      onSubmit={jest.fn()}
      onClose={() => ref.current?.close()}
    />
  );
  const { rerender } = render(sheet());
  fireEvent.press(screen.getByText("I'm not okay"));
  rerender(sheet('GET UP.'));
  fireEvent.press(screen.getByText('Close'));
  expect(screen.queryByText('GET UP.')).toBeNull();
  expect(screen.getByText(/Call or text 988/)).toBeTruthy();
  // The next one starts without them; the page has cleared the reaction by then.
  rerender(sheet());
  act(() => ref.current?.open());
  expect(screen.getByLabelText('Reflection, optional')).toBeTruthy();
});

it('comes back up with the resources when it was swiped away before the answer', () => {
  mockExpand.mockClear();
  const sheet = (safetyFlag: boolean) => (
    <CompletionSheet submitting={false} safetyFlag={safetyFlag} onSubmit={jest.fn()} onClose={jest.fn()} />
  );
  const { rerender } = render(sheet(false));
  expect(mockExpand).not.toHaveBeenCalled();
  rerender(sheet(true));
  expect(mockExpand).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Call or text 988/)).toBeTruthy();
});
