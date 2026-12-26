/**
 * Dec 26 QA: the week read "DEC 21 — 28", eight days, when the phone was in a
 * zone other than the one the server held; and there was no visible way back.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

import ReviewScreen from '../review-screen';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
}));

let mockWeek = { weekStart: '', weekEnd: '' };
let mockGoals: unknown[] = [];
jest.mock('@/hooks/useWeeklyReview', () => ({
  useWeeklyReview: () => ({
    review: { ...mockWeek, weekNumber: 52, onTrackCount: 0, totalGoals: 0, goals: mockGoals },
    loading: false,
    refreshing: false,
    error: null,
    refetch: jest.fn(),
  }),
}));

// The same Monday to Sunday, as the server sends it for users at both ends of
// the map: whatever zone this test runs in, one of them isn't it.
it.each([
  ['UTC+14', '2026-12-20T10:00:00.000Z', '2026-12-27T09:59:59.999Z'],
  ['UTC', '2026-12-21T00:00:00.000Z', '2026-12-27T23:59:59.999Z'],
  ['UTC-11', '2026-12-21T11:00:00.000Z', '2026-12-28T10:59:59.999Z'],
])('shows Monday to Sunday for a week stored in %s', (_, weekStart, weekEnd) => {
  mockWeek = { weekStart, weekEnd };
  render(<ReviewScreen />);
  expect(screen.getByText('WEEK 52 · DEC 21 — 27')).toBeTruthy();
});

it('names both months when the week crosses into the next', () => {
  mockWeek = { weekStart: '2026-12-28T00:00:00.000Z', weekEnd: '2027-01-03T23:59:59.999Z' };
  render(<ReviewScreen />);
  expect(screen.getByText('WEEK 52 · DEC 28 — JAN 3')).toBeTruthy();
});

it('has a way back', () => {
  render(<ReviewScreen />);
  fireEvent.press(screen.getByRole('button', { name: 'Go back' }));
  expect(router.back).toHaveBeenCalled();
});

describe('why the week had skips', () => {
  const row = (skipReasons?: { couldnt: number; forgot: number; chose_not_to: number }) => ({
    goalId: 'g1',
    title: 'Run',
    mentorPersonalityId: 'marcus',
    mentorName: 'Marcus',
    thisWeekCount: 1,
    lastWeekCount: 1,
    delta: 0,
    trend: 'flat',
    danger: false,
    commentary: 'Steady.',
    skipReasons,
  });
  afterEach(() => (mockGoals = []));

  it.each([
    [{ couldnt: 0, forgot: 2, chose_not_to: 1 }, '3 skips: forgot twice, chose not to once.'],
    [{ couldnt: 1, forgot: 0, chose_not_to: 3 }, "4 skips: chose not to 3 times, couldn't once."],
    [{ couldnt: 0, forgot: 2, chose_not_to: 0 }, '2 skips: forgot twice.'],
    [{ couldnt: 0, forgot: 1, chose_not_to: 0 }, '1 skip: forgot.'],
  ])('%j', (counts, line) => {
    mockGoals = [row(counts)];
    render(<ReviewScreen />);
    expect(screen.getByText(line)).toBeTruthy();
  });

  it.each([[{ couldnt: 0, forgot: 0, chose_not_to: 0 }], [undefined]])('says nothing for %j', (counts) => {
    mockGoals = [row(counts)];
    render(<ReviewScreen />);
    expect(screen.getByText('Steady.')).toBeTruthy();
    expect(screen.queryByText(/skip/)).toBeNull();
  });
});
