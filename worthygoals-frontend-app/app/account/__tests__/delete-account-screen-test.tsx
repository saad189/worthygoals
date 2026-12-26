/**
 * In-app account deletion (App Store 5.1.1(v)). Guards the confirm gate, that
 * success hands off to the account-deleted sign-out, and that a failure
 * keeps the user here with the error shown.
 */
import React from 'react';
import { Keyboard } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { router } from 'expo-router';
import userService from '@/services/UserService';
import DeleteAccountScreen from '../delete-account-screen';

jest.mock('expo-router', () => ({ router: { back: jest.fn() } }));
jest.mock('@/services/UserService', () => ({
  __esModule: true,
  default: { deleteAccount: jest.fn() },
}));
const mockLogout = jest.fn().mockResolvedValue(undefined);
jest.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ logout: mockLogout }) }));

const mockDelete = userService.deleteAccount as jest.Mock;

const typeConfirm = (text: string) =>
  fireEvent.changeText(screen.getByLabelText('Type "delete" to confirm'), text);
const pressDelete = () =>
  act(async () => {
    fireEvent.press(screen.getByLabelText('Delete my account'));
  });

describe('DeleteAccountScreen', () => {
  beforeEach(() => jest.clearAllMocks());

  it('does nothing until "delete" is typed', async () => {
    render(<DeleteAccountScreen />);
    typeConfirm('delet');
    await pressDelete();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  // It covers both buttons, so there was nothing on screen to choose with.
  it('puts the keyboard away once "delete" is typed', () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    render(<DeleteAccountScreen />);
    typeConfirm('delet');
    expect(dismiss).not.toHaveBeenCalled();
    typeConfirm('delete');
    typeConfirm('delete ');
    expect(dismiss).toHaveBeenCalledTimes(1);
    dismiss.mockRestore();
  });

  it('deletes, then signs out as account-deleted', async () => {
    mockDelete.mockResolvedValue(undefined);
    render(<DeleteAccountScreen />);
    typeConfirm(' Delete ');
    await pressDelete();
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockLogout).toHaveBeenCalledWith({ accountDeleted: true });
  });

  it('keeps BACK in its place, but dead, while deleting', async () => {
    let finish!: () => void;
    mockDelete.mockReturnValue(new Promise<void>((r) => (finish = r)));
    render(<DeleteAccountScreen />);
    typeConfirm('delete');
    await pressDelete();
    fireEvent.press(screen.getByRole('button', { name: 'Go back' }));
    expect(router.back).not.toHaveBeenCalled();
    await act(async () => finish());
  });

  it('stays signed in and shows the error when deletion fails', async () => {
    mockDelete.mockRejectedValue(new Error('Server unavailable'));
    render(<DeleteAccountScreen />);
    typeConfirm('delete');
    await pressDelete();
    expect(mockLogout).not.toHaveBeenCalled();
    expect(screen.getByText('Server unavailable')).toBeTruthy();
  });
});
