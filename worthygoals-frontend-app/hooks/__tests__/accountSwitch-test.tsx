/**
 * Two accounts, one phone, no app restart: module-level "already sent" state
 * must not outlive the account it was sent for. The auth provider, timezone
 * sync and push service are real; only the API and the device are faked.
 */
import React from 'react';
import { act, renderHook } from '@testing-library/react-native';
import * as Notifications from 'expo-notifications';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ApiService from '@/services/api.service';
import { AuthProvider, useAuth } from '../useAuth';
import { useTimezoneSync } from '../useTimezoneSync';

jest.mock('expo-router', () => ({ router: { replace: jest.fn(), canDismiss: () => false } }));
jest.mock('expo-device', () => ({ isDevice: true }));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { extra: { eas: { projectId: 'p' } } } },
}));
jest.mock('@/services/api.service', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn(), put: jest.fn() },
  postBeforeSignOut: jest.fn(),
}));
jest.mock('@/services/UserService', () => ({
  __esModule: true,
  default: { getProfile: jest.fn().mockResolvedValue({ id: 1 }) },
}));
jest.mock('@/services/observability', () => ({
  identifyUser: jest.fn(),
  resetAnalyticsUser: jest.fn(),
}));
jest.mock('@/helpers/SecureStorageUtil', () => ({
  __esModule: true,
  default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() },
}));
jest.mock('../useToastNotification', () => ({
  useToast: () => ({ showInfoMessage: jest.fn(), showErrorMessage: jest.fn() }),
}));

const post = ApiService.post as jest.Mock;
const put = ApiService.put as jest.Mock;
const REGISTER = '/notifications/token';
const registrations = () => post.mock.calls.filter(([url]) => url === REGISTER);

const queryClient = new QueryClient();
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={queryClient}>
    <AuthProvider>{children}</AuthProvider>
  </QueryClientProvider>
);
const mountTabs = async () => {
  const tabs = renderHook(() => useTimezoneSync(), { wrapper });
  await act(async () => undefined);
  return tabs;
};

let auth: { current: ReturnType<typeof useAuth> };
const signIn = () => act(() => auth.current.login('a@example.com'));
const signOut = (options?: { accountDeleted?: boolean; sessionEnded?: boolean }) =>
  act(() => auth.current.logout(options));

beforeEach(async () => {
  auth = renderHook(() => useAuth(), { wrapper }).result;
  post.mockResolvedValue({ data: {} });
  put.mockResolvedValue({ data: {} });
  (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({
    status: 'granted',
  });
  await signOut();
  jest.clearAllMocks();
});

it.each([undefined, { accountDeleted: true }, { sessionEnded: true }])(
  'registers push and sends the zone again for the next account (%p)',
  async (options) => {
    await signIn();
    (await mountTabs()).unmount();
    expect(registrations()).toHaveLength(1);
    expect(put).toHaveBeenCalledTimes(1);

    await signOut(options);
    await signIn();
    await mountTabs();

    expect(registrations()).toHaveLength(2);
    expect(put).toHaveBeenCalledTimes(2);
  },
);

it('makes no push call for a deleted account', async () => {
  await signIn();
  post.mockClear();
  await signOut({ accountDeleted: true });
  expect(post).not.toHaveBeenCalled();
});

it.each([undefined, { accountDeleted: true }, { sessionEnded: true }])(
  'ignores answers that arrive after the account they were for has left (%p)',
  async (options) => {
    const late: (() => void)[] = [];
    const pending = () => new Promise((r) => late.push(() => r({ data: {} })));
    post.mockImplementationOnce(pending);
    put.mockImplementationOnce(pending);
    await signIn();
    (await mountTabs()).unmount();
    expect(late).toHaveLength(2);

    await signOut(options);
    await act(async () => late.forEach((answer) => answer()));
    await signIn();
    await mountTabs();

    expect(registrations()).toHaveLength(2);
    expect(put).toHaveBeenCalledTimes(2);
  },
);
