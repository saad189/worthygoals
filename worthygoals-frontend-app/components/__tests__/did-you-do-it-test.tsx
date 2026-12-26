/** "Did you do it?" for yesterday's task, which has the same title as today's. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';

import DidYouDoIt from '../DidYouDoIt';

// The modal's own provider renders nothing until a native layout arrives.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  SafeAreaProvider: ({ children }: { children: unknown }) => children,
  SafeAreaView: ({ children }: { children: unknown }) => children,
}));

// iOS draws a modal until it has faded out; jest's takes it away at once.
jest.mock('react-native/Libraries/Modal/Modal', () => ({
  __esModule: true,
  default: (p: object) =>
    require('react').createElement(require('react-native').View, { ...p, visible: undefined }),
}));

const question = (task: { taskTitle?: string; taskDay?: string }) => (
  <DidYouDoIt
    visible={!!task.taskTitle}
    {...task}
    onYes={jest.fn()}
    onNotToday={jest.fn()}
    onDismiss={jest.fn()}
  />
);
const ask = (taskDay: string) => render(question({ taskTitle: 'Run', taskDay }));

beforeEach(() => jest.useFakeTimers({ now: new Date(2026, 9, 19, 0, 30) }));
afterEach(() => jest.useRealTimers());

it('names the day, and does not say today', () => {
  ask('2026-10-18');
  expect(screen.getByText('Run · Oct 18')).toBeTruthy();
  expect(screen.getByText('No')).toBeTruthy();
  expect(screen.queryByText('Not today')).toBeNull();
});

it('keeps its words while it fades out', () => {
  const { rerender } = ask('2026-10-18');
  rerender(question({}));
  expect(screen.getByText('Run · Oct 18')).toBeTruthy();
  expect(screen.getByText('No')).toBeTruthy();
});

it("keeps its words for today's task", () => {
  ask('2026-10-19');
  expect(screen.getByText('Run')).toBeTruthy();
  expect(screen.getByText('Not today')).toBeTruthy();
});
