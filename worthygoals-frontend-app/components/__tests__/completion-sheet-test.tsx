/** Dec 26 QA on the "Done." sheet: mood boxes, "LOGGED" before saving, an unnamed field. */
import React from 'react';
import { configure, fireEvent, render, screen } from '@testing-library/react-native';

import CompletionSheet from '../CompletionSheet';

// Drawn without being opened: a closed sheet is hidden from VoiceOver.
configure({ defaultIncludeHiddenElements: true });

// The sheet's animations outlive a test; only what's drawn inside it matters here.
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
it('scrolls, clears the tab bar and keeps the field in view while writing', () => {
  render(
    <CompletionSheet submitting={false} bottomInset={80} onSubmit={jest.fn()} onClose={jest.fn()} />,
  );
  const scroll = () => screen.getByTestId('scroll');
  const laidOut = () => fireEvent(scroll(), 'layout', { nativeEvent: { layout: { height: 300 } } });
  expect(scroll().props.contentContainerStyle).toEqual({ paddingBottom: 80 });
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
