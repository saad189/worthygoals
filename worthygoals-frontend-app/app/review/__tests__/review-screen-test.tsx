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
jest.mock('@/hooks/useWeeklyReview', () => ({
  useWeeklyReview: () => ({
    review: { ...mockWeek, weekNumber: 52, onTrackCount: 0, totalGoals: 0, goals: [] },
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
