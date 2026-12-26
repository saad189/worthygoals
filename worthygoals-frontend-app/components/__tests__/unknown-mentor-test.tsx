/**
 * The goal's mentor is unknown when it has none, or when the mentors list
 * didn't load. The sheets named Marcus or drew his "M", whoever the mentor was.
 */
import React from 'react';
import { render, screen } from '@testing-library/react-native';

import CompletionSheet from '../CompletionSheet';
import DidYouDoIt from '../DidYouDoIt';

jest.mock('@gorhom/bottom-sheet', () => {
  const Open = ({ children }: { children: unknown }) => children;
  return { __esModule: true, default: Open, BottomSheetScrollView: Open, BottomSheetBackdrop: () => null };
});

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const hidden = { includeHiddenElements: true };

it('asks without naming a mentor nobody chose', () => {
  const props = { visible: true, taskTitle: 'Run', onYes: jest.fn(), onNotToday: jest.fn(), onDismiss: jest.fn() };
  const { rerender } = render(<DidYouDoIt {...props} personalityId={null} />);
  expect(screen.getByText('your mentor is waiting for the answer.')).toBeTruthy();
  expect(screen.queryByText('M', hidden)).toBeNull();

  rerender(<DidYouDoIt {...props} personalityId="lyra" />);
  expect(screen.getByText('lyra is waiting for the answer.')).toBeTruthy();
});

it('reacts as "Your mentor" without Marcus\'s avatar', () => {
  render(
    <CompletionSheet
      taskTitle="Run"
      personalityId={null}
      mentorReaction="Good."
      submitting={false}
      onSubmit={jest.fn()}
      onClose={jest.fn()}
    />,
  );
  expect(screen.getByText('Your mentor', hidden)).toBeTruthy();
  expect(screen.queryByText('M', hidden)).toBeNull();
});
