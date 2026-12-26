/**
 * Sign-out only cleared the phone, so the refresh token stayed valid for weeks.
 * AuthService and the API client are real; only the network is faked.
 */
import React from 'react';
import { act, renderHook } from '@testing-library/react-native';
import axios from 'axios';

import { ACCESS_TOKEN, REFRESH_TOKEN } from '@/constants';
import { AuthProvider, useAuth } from '../useAuth';

const mockStore = new Map<string, unknown>();
jest.mock('@/helpers/SecureStorageUtil', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockStore.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: unknown) => void mockStore.set(k, v)),
    removeItem: jest.fn(async (k: string) => void mockStore.delete(k)),
  },
}));
jest.mock('expo-router', () => ({ router: { replace: jest.fn(), canDismiss: () => false } }));
jest.mock('@/services/UserService', () => ({
  __esModule: true,
  default: { getProfile: jest.fn().mockResolvedValue({ id: 1 }) },
}));
jest.mock('@/services/push.service', () => ({
  syncPushToken: jest.fn(),
  unregisterPushToken: jest.fn(),
  forgetPushToken: jest.fn(),
}));
jest.mock('@/services/observability', () => ({
  identifyUser: jest.fn(),
  resetAnalyticsUser: jest.fn(),
}));
jest.mock('../useToastNotification', () => ({
  useToast: () => ({ showInfoMessage: jest.fn(), showErrorMessage: jest.fn() }),
}));

const post = jest.spyOn(axios, 'post');

const signedIn = async () => {
  const { result } = renderHook(() => useAuth(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <AuthProvider>{children}</AuthProvider>
    ),
  });
  await act(() => result.current.login('a@example.com'));
  return result;
};

beforeEach(() => {
  mockStore.clear();
  mockStore.set(ACCESS_TOKEN, 'access');
  mockStore.set(REFRESH_TOKEN, 'refresh');
  post.mockReset().mockResolvedValue({ data: undefined });
});

it.each([
  ['the server accepts', () => undefined],
  ['offline', () => post.mockRejectedValue(new axios.AxiosError('Network Error'))],
  [
    'the token is refused',
    () =>
      post.mockRejectedValue(
        new axios.AxiosError('', undefined, undefined, undefined, { status: 401 } as never),
      ),
  ],
])('ends the session with one bounded call and signs out: %s', async (_label, arrange) => {
  const auth = await signedIn();
  arrange();
  await act(() => auth.current.logout());

  // Exactly one: no refresh, no retry.
  expect(post).toHaveBeenCalledTimes(1);
  const [url, , options] = post.mock.calls[0];
  expect(url).toMatch(/\/auth\/logout$/);
  expect(options?.headers).toEqual({ Authorization: 'Bearer access' });
  expect(options?.timeout).toBe(3000);
  expect(auth.current.isAuthenticated).toBe(false);
  expect(mockStore.size).toBe(0);
});

it('makes no call for a deleted account', async () => {
  const auth = await signedIn();
  await act(() => auth.current.logout({ accountDeleted: true }));
  expect(post).not.toHaveBeenCalled();
  expect(auth.current.isAuthenticated).toBe(false);
});
