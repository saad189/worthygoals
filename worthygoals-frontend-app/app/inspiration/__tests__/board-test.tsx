/** The empty board stood outside the list, so it could not be pulled. */
import React from 'react';
import { RefreshControl } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';

import BoardScreen from '../default-screen';

jest.mock('expo-router', () => ({ useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }) }));
const mockRefresh = jest.fn().mockResolvedValue(undefined);
jest.mock('@/hooks/useBoard', () => ({
  __esModule: true,
  default: () => ({ items: [], loading: false, error: null, refresh: mockRefresh }),
}));

it('can be pulled when it is empty', async () => {
  render(<BoardScreen />);
  expect(screen.getByText('nothing here yet.')).toBeTruthy();
  await act(async () => screen.UNSAFE_getByType(RefreshControl).props.onRefresh());
  expect(mockRefresh).toHaveBeenCalledTimes(1);
});
