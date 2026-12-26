/**
 * The sign-out redirect replaces only the top screen. Leaving from a screen
 * pushed over the tabs (delete account) kept the old user's tabs mounted, one
 * back-swipe under the next user's home.
 */
import React, { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { act } from '@testing-library/react-native';
import { Redirect, router, Stack, useSegments } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';
import { AuthProvider, useAuth } from '../useAuth';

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
jest.mock('@/helpers/SecureStorageUtil', () => ({
  __esModule: true,
  default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() },
}));
jest.mock('../useToastNotification', () => ({
  useToast: () => ({ showInfoMessage: jest.fn(), showErrorMessage: jest.fn() }),
}));

let auth: ReturnType<typeof useAuth>;
let mounted: number[] = [];
let count = 0;

function Home() {
  const [id] = useState(() => ++count);
  useEffect(() => {
    mounted.push(id);
    return () => void (mounted = mounted.filter((m) => m !== id));
  }, [id]);
  return <Text>home</Text>;
}

// The guard in app/_layout.tsx.
function Guarded() {
  auth = useAuth();
  const segments = useSegments() as string[];
  return (
    <>
      {!auth.isAuthenticated && segments.length > 0 && segments[0] !== 'auth' && (
        <Redirect href={'/auth/start-auth' as never} />
      )}
      <Stack />
    </>
  );
}

it("unmounts the previous user's tabs when they leave from a pushed screen", async () => {
  const nested = () => <Stack />;
  const screen = () => <Text>screen</Text>;
  const app = renderRouter(
    {
      _layout: () => (
        <AuthProvider>
          <Guarded />
        </AuthProvider>
      ),
      '(tabs)/_layout': nested,
      '(tabs)/home-screen': Home,
      'account/_layout': nested,
      'account/delete': screen,
      'auth/_layout': nested,
      'auth/start-auth': screen,
    },
    { initialUrl: '/auth/start-auth' },
  );
  await act(() => auth.login('a@example.com'));
  await act(async () => router.push('/account/delete' as never));
  expect(mounted).toEqual([1]);

  await act(() => auth.logout({ accountDeleted: true }));
  expect(app.getPathname()).toBe('/auth/start-auth');
  expect(mounted).toEqual([]);

  await act(() => auth.login('b@example.com'));
  expect(mounted).toEqual([2]);
  expect(router.canGoBack()).toBe(false);
});
