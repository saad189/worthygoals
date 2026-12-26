/** A new account must not start on UTC: every "today" is computed in its zone. */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import userService from '@/services/UserService';
import RegisterProfileScreen from '../register-profile-screen';

jest.mock('expo-router', () => ({ useNavigation: () => ({ navigate: jest.fn() }) }));
jest.mock('@react-native-community/datetimepicker', () => 'DateTimePicker');
jest.mock('@/services/UserService', () => ({
  __esModule: true,
  default: { createProfile: jest.fn().mockResolvedValue({ id: 1 }) },
}));
jest.mock('@/helpers/LocationUtil', () => ({
  getUserLocationAsync: jest.fn().mockResolvedValue(null),
}));
jest.mock('@/hooks', () => ({
  useAuth: () => ({ userProfile: { email: 'a@example.com' }, setUserProfile: jest.fn() }),
  useLoader: () => ({ isLoading: false, setLoading: jest.fn() }),
  useToast: () => ({ showErrorMessage: jest.fn(), showInfoMessage: jest.fn() }),
}));

it('creates the profile in the device timezone', async () => {
  jest
    .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
    .mockReturnValue({ timeZone: 'Asia/Karachi' } as Intl.ResolvedDateTimeFormatOptions);
  render(<RegisterProfileScreen />);
  fireEvent.changeText(screen.getByLabelText('First name'), 'Ada');
  fireEvent.changeText(screen.getByLabelText('Last name'), 'Byron');
  fireEvent.press(screen.getByText('Female'));
  fireEvent.press(screen.getByRole('button', { name: 'Date of birth' }));
  fireEvent.press(screen.getByText('OK'));
  await act(async () => {
    fireEvent.press(screen.getByText('Continue'));
  });

  expect(userService.createProfile).toHaveBeenCalledWith(
    expect.objectContaining({ firstName: 'Ada', timezone: 'Asia/Karachi' }),
  );
});
