/**
 * Signing up and leaving before typing the emailed code was a dead end: login
 * said the password was wrong and signing up again said the user exists. The
 * router, the auth screens and AuthService are real; only the API is faked.
 */
import React from 'react';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';

import ApiService from '@/services/api.service';
import AuthLayout from '../_layout';
import Login from '../login';
import NewPassword from '../new-password';
import ResetPassword from '../reset-password';
import VerifyEmail from '../verify-email';

jest.mock('@/services/api.service', () => ({
  __esModule: true,
  default: { post: jest.fn() },
}));
jest.mock('@/hooks/useMotion', () => ({ useSlide: () => (animation: string) => animation }));
jest.mock('@/hooks', () => ({
  useAuth: () => ({ isAuthenticated: false, login: jest.fn(), checkAuth: async () => false }),
  useLoader: () => ({ isLoading: false, setLoading: jest.fn() }),
  useToast: () => ({
    showErrorMessage: jest.fn(),
    showInfoMessage: jest.fn(),
    showSuccessMessage: jest.fn(),
  }),
}));

const post = ApiService.post as jest.Mock;
const EMAIL = 'ada@example.com';
const PASSWORD = 'Testonly1!';

const open = async (path: string) => {
  const app = renderRouter(
    {
      'auth/_layout': AuthLayout,
      'auth/login': Login,
      'auth/verify-email': VerifyEmail,
      'auth/new-password': NewPassword,
      'auth/reset-password': ResetPassword,
    },
    { initialUrl: '/auth/login' },
  );
  await act(async () => undefined);
  if (path !== '/auth/login') await act(async () => router.push(path as never));
  return app;
};
const type = (label: string, value: string) =>
  fireEvent.changeText(screen.getByLabelText(label), value);
const press = (name: string) =>
  act(async () => void fireEvent.press(screen.getByRole('button', { name })));

beforeEach(() => post.mockReset().mockResolvedValue({ data: 'EMAIL' }));

it('goes from login to the code screen, offers a new code, and back with the email', async () => {
  const app = await open('/auth/login');
  // The backend's answer for Cognito's UserNotConfirmedException.
  post.mockRejectedValueOnce({
    response: { status: 400, data: { statusCode: 400, message: 'User is not confirmed.' } },
  });
  type('Email', EMAIL);
  type('Password', PASSWORD);
  await press('Sign in');
  expect(app.getPathname()).toBe('/auth/verify-email');
  expect(screen.getByText(`Please enter the code received on ${EMAIL}`)).toBeTruthy();

  await press('Resend code');
  expect(post).toHaveBeenLastCalledWith('/auth/confirmation-code', { email: EMAIL });

  type('Code', '123456');
  await press('Verify');
  expect(app.getPathname()).toBe('/auth/login');
  expect(screen.getByLabelText('Email').props.value).toBe(EMAIL);
});

it('takes the typed email along to the password reset', async () => {
  const app = await open('/auth/login');
  type('Email', EMAIL);
  await press('Forgot your password?');
  expect(app.getPathname()).toBe('/auth/reset-password');
  await press('Send instructions');
  expect(post).toHaveBeenLastCalledWith('/auth/forgot-password-code', { email: EMAIL });
  expect(app.getPathname()).toBe('/auth/new-password');
});

it('fills in the email after a password reset', async () => {
  const app = await open(`/auth/new-password?email=${EMAIL}`);
  type('Code', '123456');
  type('New password', PASSWORD);
  type('Repeat new password', PASSWORD);
  await press('Update password');
  expect(app.getPathname()).toBe('/auth/login');
  expect(screen.getByLabelText('Email').props.value).toBe(EMAIL);
});
