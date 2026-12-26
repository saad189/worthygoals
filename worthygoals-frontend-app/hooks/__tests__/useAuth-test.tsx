/**
 * Guards D3: isAuthenticated must not be committed before the work that can
 * fail has succeeded.
 *
 * login() set the flag first and then awaited the profile fetch. A rejection
 * left the user "logged in" while app/index.tsx recovered the rejection and
 * routed to start-auth. The Stacks() guard only redirects in the other
 * direction, so nothing corrected it — and login.tsx suppresses its
 * remembered-email prefill whenever isAuthenticated is true, so the sign-in
 * screen read as a first launch.
 */
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { CanceledError } from 'axios';

import userService from '@/services/UserService';
import { authEmitter } from '@/core';
import { clearTokens } from '@/helpers';
import { unregisterPushToken } from '@/services/push.service';
import { queryClient } from '@/core/queryClient';
import { AuthProvider, useAuth } from '../useAuth';
import { identifyUser, resetAnalyticsUser } from '@/services/observability';

jest.mock('@/services/observability', () => ({
  identifyUser: jest.fn(),
  resetAnalyticsUser: jest.fn(),
}));

jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), canDismiss: () => false },
  useNavigation: () => ({ dispatch: jest.fn(), replace: jest.fn() }),
}));
jest.mock('@/services/UserService', () => ({
  __esModule: true,
  default: { getProfile: jest.fn() },
}));
jest.mock('@/services/push.service', () => ({
  syncPushToken: jest.fn(),
  unregisterPushToken: jest.fn().mockResolvedValue(undefined),
  forgetPushToken: jest.fn(),
}));
jest.mock('@/services/onboarding.service', () => ({
  __esModule: true,
  default: { reset: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('@/helpers', () => ({
  clearTokens: jest.fn().mockResolvedValue(undefined),
  decodeJwtToken: jest.fn(() => ({ email: 'user@example.com' })),
  getUserLocationAsync: jest.fn().mockResolvedValue(null),
}));
jest.mock('@/helpers/SecureStorageUtil', () => ({
  __esModule: true,
  default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() },
}));
const mockShowInfo = jest.fn();
jest.mock('./../useToastNotification', () => ({
  useToast: () => ({
    showInfoMessage: (message: string) => mockShowInfo(message),
    showErrorMessage: jest.fn(),
  }),
}));
jest.mock('@/core/queryClient', () => ({ queryClient: { clear: jest.fn() } }));

const mockUserService = userService as jest.Mocked<typeof userService>;
const mockReplace = router.replace as unknown as jest.Mock;

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <AuthProvider>{children}</AuthProvider>
);

describe('useAuth.login', () => {
  beforeEach(() => jest.clearAllMocks());

  it('authenticates and routes home once the profile resolves', async () => {
    mockUserService.getProfile.mockResolvedValue({ id: 1, email: 'user@example.com' } as never);

    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => {
      await result.current.login('user@example.com');
    });

    await waitFor(() => expect(result.current.isAuthenticated).toBe(true));
    expect(mockReplace).toHaveBeenCalled();
  });

  it('leaves the user unauthenticated when the profile fetch rejects', async () => {
    mockUserService.getProfile.mockRejectedValue(new Error('network'));

    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => {
      await result.current.login('user@example.com').catch(() => undefined);
    });

    expect(result.current.isAuthenticated).toBe(false);
    // And it must not have navigated into the authenticated stack.
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('opens the app on cached data when the server returns a 5xx', async () => {
    mockUserService.getProfile.mockRejectedValue(
      Object.assign(new Error('Internal Server Error'), {
        isAxiosError: true,
        response: { status: 500 },
      }),
    );

    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => {
      await result.current.login('user@example.com');
    });

    await waitFor(() => expect(result.current.isAuthenticated).toBe(true));
  });

  it('still rejects a 4xx — the session itself is the problem', async () => {
    mockUserService.getProfile.mockRejectedValue(
      Object.assign(new Error('Unauthorized'), {
        isAxiosError: true,
        response: { status: 401 },
      }),
    );

    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => {
      await result.current.login('user@example.com').catch(() => undefined);
    });

    expect(result.current.isAuthenticated).toBe(false);
  });

  // The API client cancels the request when the refresh token is refused. It has
  // no response, like an offline one, and today was drawn for a second.
  it('does not open the app on a session the server has ended', async () => {
    mockUserService.getProfile.mockRejectedValue(new CanceledError('Session expired, please log in again.'));

    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => {
      await result.current.login('user@example.com').catch(() => undefined);
    });

    expect(result.current.isAuthenticated).toBe(false);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('routes a user with no profile to the profile step, still authenticated', async () => {
    mockUserService.getProfile.mockResolvedValue(null as never);

    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => {
      await result.current.login('user@example.com');
    });

    await waitFor(() => expect(result.current.isAuthenticated).toBe(true));
    expect(String(mockReplace.mock.calls[0][0])).toContain('profile');
  });
});


/**
 * Guards D4: sign-out issued three competing navigations, and any of its three
 * unguarded awaits rejecting skipped the cache clear, the state change, the
 * toast and all navigation — leaving the user signed in with tokens partially
 * cleared, invisibly, because the context typed logout as `() => void` while
 * it was async.
 */
describe('useAuth.logout', () => {
  const mockClearTokens = clearTokens as jest.Mock;
  const mockUnregister = unregisterPushToken as jest.Mock;
  const mockQueryClear = queryClient.clear as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    mockClearTokens.mockResolvedValue(undefined);
    mockUnregister.mockResolvedValue(undefined);
  });

  async function signedInHook() {
    mockUserService.getProfile.mockResolvedValue({ id: 1 } as never);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => {
      await result.current.login('user@example.com');
    });
    await waitFor(() => expect(result.current.isAuthenticated).toBe(true));
    return result;
  }

  it('signs the user out', async () => {
    const result = await signedInHook();

    await act(async () => {
      await result.current.logout();
    });

    expect(result.current.isAuthenticated).toBe(false);
    expect(mockQueryClear).toHaveBeenCalled();
  });

  it.each([
    ['the push-token call rejects', () => mockUnregister.mockRejectedValue(new Error('offline'))],
    ['the keychain rejects', () => mockClearTokens.mockRejectedValue(new Error('keychain'))],
  ])('still completes sign-out when %s', async (_label, arrange) => {
    const result = await signedInHook();
    arrange();

    await act(async () => {
      await result.current.logout();
    });

    // The whole point: a failing step must not strand the user signed in.
    expect(result.current.isAuthenticated).toBe(false);
    expect(mockQueryClear).toHaveBeenCalled();
  });

  it('clears tokens even when the push-token call fails first', async () => {
    const result = await signedInHook();
    mockUnregister.mockRejectedValue(new Error('offline'));

    await act(async () => {
      await result.current.logout();
    });

    expect(mockClearTokens).toHaveBeenCalled();
  });

  it('skips the push-token call for a deleted account but still clears everything', async () => {
    const result = await signedInHook();

    await act(async () => {
      await result.current.logout({ accountDeleted: true });
    });

    expect(mockUnregister).not.toHaveBeenCalled();
    expect(mockClearTokens).toHaveBeenCalled();
    expect(mockQueryClear).toHaveBeenCalled();
    expect(result.current.isAuthenticated).toBe(false);
  });

  it('says the session ended when it ended by itself', async () => {
    const result = await signedInHook();

    await act(async () => void authEmitter.emit('logout'));

    expect(result.current.isAuthenticated).toBe(false);
    expect(mockShowInfo.mock.calls).toEqual([['Your session ended. Sign in again.']]);
  });

  it.each([
    ['Signed out.', undefined],
    ['Your account has been deleted.', { accountDeleted: true }],
  ])('keeps "%s" when a late logout event arrives during it', async (message, options) => {
    const result = await signedInHook();
    mockClearTokens.mockImplementationOnce(async () => void authEmitter.emit('logout'));

    await act(async () => {
      await result.current.logout(options);
    });

    expect(mockShowInfo.mock.calls).toEqual([[message]]);
  });

  it('identifies analytics by the numeric id on login and resets it on logout', async () => {
    const result = await signedInHook();
    expect(identifyUser).toHaveBeenCalledWith(1);
    expect(identifyUser).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.logout();
    });
    expect(resetAnalyticsUser).toHaveBeenCalled();
  });
});
