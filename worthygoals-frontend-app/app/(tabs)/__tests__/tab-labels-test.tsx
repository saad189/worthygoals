/** Dec 26 QA: VoiceOver read "today, tab, 1 of 6" with five tabs on screen. */
import React from 'react';
import { render } from '@testing-library/react-native';

import TabLayout from '../_layout';

const mockOptions: { href?: null; title?: string; tabBarAccessibilityLabel?: string }[] = [];
jest.mock('expo-router', () => {
  const Tabs = ({ children }: { children: unknown }) => children;
  Tabs.Screen = ({ options }: { options: (typeof mockOptions)[number] }) => {
    mockOptions.push(options);
    return null;
  };
  return { Tabs };
});
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
jest.mock('@/hooks/useTimezoneSync', () => ({ useTimezoneSync: jest.fn() }));

it('counts the tabs that are on the bar', () => {
  render(<TabLayout />);
  const visible = mockOptions.filter((o) => o.href !== null);
  expect(visible.map((o) => o.tabBarAccessibilityLabel)).toEqual(
    visible.map((o, i) => `${o.title}, tab, ${i + 1} of ${visible.length}`),
  );
});
