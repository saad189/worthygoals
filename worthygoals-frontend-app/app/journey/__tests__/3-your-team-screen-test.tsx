import React from 'react';
import { render, screen } from '@testing-library/react-native';

import YourTeamScreen from '../3-your-team-screen';

let mockParams: { hard?: string; answered?: string };

jest.mock('expo-router', () => ({
  useNavigation: () => ({ navigate: jest.fn() }),
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/services/observability', () => ({ track: jest.fn() }));

it('claims a match only when questions were answered', () => {
  mockParams = { hard: '6', answered: '6' };
  const { unmount } = render(<YourTeamScreen />);
  expect(screen.getByText('BASED ON YOUR ANSWERS')).toBeTruthy();
  expect(screen.getAllByText('· MATCH')).toHaveLength(1);
  unmount();

  mockParams = { hard: '0', answered: '0' };
  render(<YourTeamScreen />);
  expect(screen.queryByText('BASED ON YOUR ANSWERS')).toBeNull();
  expect(screen.queryByText('· MATCH')).toBeNull();
  expect(screen.getByRole('button', { name: 'Start with Marcus' })).toBeTruthy();
});
