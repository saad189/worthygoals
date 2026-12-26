/** Dec 26 QA: VoiceOver read "today, tab, 1 of 6" with five tabs on screen. */
import React from 'react';
import { render } from '@testing-library/react-native';

import TabLayout from '../_layout';

type MockOptions = {
  href?: null;
  title?: string;
  tabBarAccessibilityLabel?: string;
  tabBarLabelStyle?: unknown;
};
const mockOptions: MockOptions[] = [];
let mockOpenTab = 'home-screen';
beforeEach(() => {
  mockOptions.length = 0;
});
jest.mock('expo-router', () => {
  const Tabs = ({ children }: { children: unknown }) => children;
  Tabs.Screen = ({ options }: { options: MockOptions | ((p: object) => MockOptions) }) => {
    const navigation = { getState: () => ({ index: 0, routes: [{ name: mockOpenTab }] }) };
    mockOptions.push(typeof options === 'function' ? options({ navigation }) : options);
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

// Messages have no tab of their own, and with none lit nothing said where you were.
it.each([
  ['chat-list-screen', true],
  ['home-screen', false],
])('on %s, team is lit: %p', (openTab, isLit) => {
  mockOpenTab = openTab;
  render(<TabLayout />);
  const lit = mockOptions.filter((o) => o.tabBarLabelStyle).map((o) => o.title);
  expect(lit).toEqual(isLit ? ['team'] : []);
  const labels = mockOptions.map((o) => o.tabBarAccessibilityLabel);
  expect(labels.filter((l) => l?.endsWith(', selected'))).toEqual(
    isLit ? ['team, tab, 3 of 5, selected'] : [],
  );
});
