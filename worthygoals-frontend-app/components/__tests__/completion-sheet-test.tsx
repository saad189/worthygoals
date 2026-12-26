/** Dec 26 QA on the "Done." sheet: mood boxes, "LOGGED" before saving, an unnamed field. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import CompletionSheet from '../CompletionSheet';

// The sheet's animations outlive a test; only what's drawn inside it matters here.
jest.mock('@gorhom/bottom-sheet', () => {
  const Open = ({ children }: { children: unknown }) => children;
  return { __esModule: true, default: Open, BottomSheetView: Open, BottomSheetBackdrop: () => null };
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
