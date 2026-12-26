/** "Logged out!" lay over "I already have an account" and took its first tap. */
import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ToastProvider, useToast } from '../useToastNotification';

let toast: ReturnType<typeof useToast>;
function Page() {
  toast = useToast();
  return <Text>page</Text>;
}

it('shows below the status bar and never takes a touch', () => {
  jest.useFakeTimers();
  render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 400, height: 900 },
        insets: { top: 62, bottom: 34, left: 0, right: 0 },
      }}
    >
      <ToastProvider>
        <Page />
      </ToastProvider>
    </SafeAreaProvider>,
  );
  act(() => toast.showInfoMessage('Signed out.'));

  const parents: { props: Record<string, never> }[] = [];
  for (let n = screen.getByText('Signed out.').parent; n; n = n.parent) parents.push(n as never);
  expect(parents.some((n) => n.props.pointerEvents === 'none')).toBe(true);
  expect(parents.map((n) => StyleSheet.flatten(n.props.style))).toContainEqual(
    expect.objectContaining({ position: 'absolute', top: 62, bottom: 'auto' }),
  );
  jest.useRealTimers();
});
