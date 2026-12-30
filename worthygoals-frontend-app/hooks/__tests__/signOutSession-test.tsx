/**
 * Sign-out only cleared the phone, so the refresh token stayed valid for weeks.
 * AuthService, the push service and the API client are real; only the network
 * and the device are faked.
 */
import React from 'react';
import { act, renderHook } from '@testing-library/react-native';
import axios from 'axios';
import * as Notifications from 'expo-notifications';

import { ACCESS_TOKEN, REFRESH_TOKEN, UNANSWERED_GOAL } from '@/constants';
import Storage from '@/helpers/StorageUtilAsync';
import ApiService from '@/services/api.service';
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
let mockIsDevice = false;
jest.mock('expo-device', () => ({
  __esModule: true,
  get isDevice() {
    return mockIsDevice;
  },
}));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { extra: { eas: { projectId: 'p' } } } },
}));
jest.mock('@/services/observability', () => ({
  identifyUser: jest.fn(),
  resetAnalyticsUser: jest.fn(),
}));
jest.mock('../useToastNotification', () => ({
  useToast: () => ({ showInfoMessage: jest.fn(), showErrorMessage: jest.fn() }),
}));

const post = jest.spyOn(axios, 'post');
const ACCESS = `h.${Buffer.from('{"username":"u"}').toString('base64')}.s`;
const refused = () =>
  new axios.AxiosError('', undefined, undefined, undefined, { status: 401 } as never);
const isRefresh = (url: string) => url.endsWith('/auth/refresh-token');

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
  mockStore.set(ACCESS_TOKEN, ACCESS);
  mockStore.set(REFRESH_TOKEN, 'refresh');
  post.mockReset().mockResolvedValue({ data: undefined });
});

it.each([
  ['the server accepts', () => undefined],
  ['offline', () => post.mockRejectedValue(new axios.AxiosError('Network Error'))],
])('ends the session with one bounded call and signs out: %s', async (_label, arrange) => {
  const auth = await signedIn();
  arrange();
  await act(() => auth.current.logout());

  expect(post).toHaveBeenCalledTimes(1);
  const [url, , options] = post.mock.calls[0];
  expect(url).toMatch(/\/auth\/logout$/);
  expect(options?.headers).toEqual({ Authorization: `Bearer ${ACCESS}` });
  expect(options?.timeout).toBeGreaterThan(0);
  expect(options?.timeout).toBeLessThanOrEqual(3000);
  expect(auth.current.isAuthenticated).toBe(false);
  expect(mockStore.size).toBe(0);
});

it('ends the session with a fresh token when the access token has expired', async () => {
  const auth = await signedIn();
  post.mockImplementation(async (url, _body, options) => {
    if (isRefresh(url)) return { data: { accessToken: 'fresh', idToken: 'id' } };
    if (options?.headers?.Authorization !== 'Bearer fresh') throw refused();
    return { data: undefined };
  });
  await act(() => auth.current.logout());

  expect(post).toHaveBeenCalledTimes(3);
  await expect(post.mock.results[2].value).resolves.toEqual({ data: undefined });
  expect(auth.current.isAuthenticated).toBe(false);
  expect(mockStore.size).toBe(0);
});

it('signs out once when the refresh token is refused too', async () => {
  const auth = await signedIn();
  post.mockRejectedValue(refused());
  await act(() => auth.current.logout());
  expect(post).toHaveBeenCalledTimes(2);
  expect(auth.current.isAuthenticated).toBe(false);
  expect(mockStore.size).toBe(0);
});

it('does not wait for a hung refresh, and drops its late answer', async () => {
  const auth = await signedIn();
  let answer!: (value: unknown) => void;
  post.mockImplementation((url) =>
    isRefresh(url) ? new Promise((r) => (answer = r)) : Promise.reject(refused()),
  );
  jest.useFakeTimers();
  try {
    await act(async () => {
      const done = auth.current.logout();
      await jest.advanceTimersByTimeAsync(3000);
      await done;
    });
  } finally {
    jest.useRealTimers();
  }
  expect(auth.current.isAuthenticated).toBe(false);

  await act(async () => answer({ data: { accessToken: 'late', idToken: 'late' } }));
  expect(mockStore.size).toBe(0);
  expect(post).toHaveBeenCalledTimes(2);
});

// It waited up to 3 seconds for calls that could only be refused, with today on
// screen under "Your session ended".
it('does not wait for the server when the server has ended the session', async () => {
  const auth = await signedIn();
  post.mockImplementation(() => new Promise(() => undefined));
  await act(() => auth.current.logout({ sessionEnded: true }));
  expect(post).not.toHaveBeenCalled();
  expect(auth.current.isAuthenticated).toBe(false);
  expect(mockStore.size).toBe(0);
});

it('makes no call for a deleted account', async () => {
  const auth = await signedIn();
  await act(() => auth.current.logout({ accountDeleted: true }));
  expect(post).not.toHaveBeenCalled();
  expect(auth.current.isAuthenticated).toBe(false);
});

// Or the next user of the phone would be asked about it.
it.each([undefined, { accountDeleted: true }, { sessionEnded: true }])(
  'forgets a goal that was signed without an answer (%p)',
  async (options) => {
    const auth = await signedIn();
    await Storage.setItem(UNANSWERED_GOAL, 'goal-1');
    await act(() => auth.current.logout(options));
    expect(await Storage.getItem(UNANSWERED_GOAL)).toBeNull();
  },
);

// It went through the API client: 10 s for the call, 10 more for a refresh, and
// then sign-out's own 3.
describe('on a phone that gets pushes', () => {
  const register = jest.spyOn(ApiService, 'post');
  const isUnregister = (url: string) => url.endsWith('/notifications/token/unregister');
  const signedInWithPush = async () => {
    const auth = await signedIn();
    await act(async () => undefined);
    expect(register).toHaveBeenCalledTimes(1);
    return auth;
  };

  beforeEach(() => {
    mockIsDevice = true;
    register.mockReset().mockResolvedValue({ data: {} } as never);
    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ status: 'granted' } as never);
  });
  afterEach(() => {
    mockIsDevice = false;
  });

  it('gives up on a server that never answers after 3 seconds in all', async () => {
    const auth = await signedInWithPush();
    post.mockImplementation(
      (_url, _body, options) =>
        new Promise((_, reject) =>
          setTimeout(() => reject(new axios.AxiosError('timeout')), options?.timeout),
        ),
    );
    jest.useFakeTimers();
    try {
      await act(async () => {
        void auth.current.logout();
        await jest.advanceTimersByTimeAsync(3010);
      });
    } finally {
      jest.useRealTimers();
    }
    expect(auth.current.isAuthenticated).toBe(false);
    expect(mockStore.size).toBe(0);
    expect(post.mock.calls.filter(([url]) => isUnregister(url))).toHaveLength(1);
  });

  it('removes the push token, then ends the session, with an expired access token', async () => {
    const auth = await signedInWithPush();
    const done: unknown[] = [];
    post.mockImplementation(async (url, body, options) => {
      if (isRefresh(url)) return { data: { accessToken: 'fresh', idToken: 'id' } };
      if (options?.headers?.Authorization !== 'Bearer fresh') throw refused();
      done.push([url.split('/').pop(), body]);
      return { data: undefined };
    });
    await act(() => auth.current.logout());

    expect(done).toEqual([
      ['unregister', { token: 'ExponentPushToken[test]' }],
      ['logout', undefined],
    ]);
    // Refused once, refreshed once.
    expect(post).toHaveBeenCalledTimes(4);
    expect(mockStore.size).toBe(0);
  });
});
