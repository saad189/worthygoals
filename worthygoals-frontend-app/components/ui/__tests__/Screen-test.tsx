/**
 * "Create new password" ended behind the keyboard: the page was padded from its
 * own top, so under a native header the padding was short by the header's height.
 */
import React from 'react';
import { Keyboard, KeyboardAvoidingView, ScrollView, StyleSheet, Text } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { HeaderHeightContext } from '@react-navigation/elements';

import Screen from '../Screen';

it('ends the page at the keyboard, under a native header too', async () => {
  const listen = jest.spyOn(Keyboard, 'addListener');
  render(
    <HeaderHeightContext.Provider value={120}>
      <Screen scroll avoidKeyboard edges={['bottom']}>
        <Text>form</Text>
      </Screen>
    </HeaderHeightContext.Provider>,
  );
  const page = () => screen.UNSAFE_getByType(KeyboardAvoidingView).children[0] as never;
  const layout = { x: 0, y: 0, width: 400, height: 746 }; // the window from 120 to 866
  await act(async () => void fireEvent(page(), 'layout', { persist: jest.fn(), nativeEvent: { layout } }));

  const show = listen.mock.calls.find(([name]) => name === 'keyboardWillShow')![1];
  await act(async () => show({ endCoordinates: { screenY: 583 } } as never));

  expect(StyleSheet.flatten((page() as { props: { style: object } }).props.style)).toMatchObject({
    paddingBottom: 866 - 583,
  });
  // Around the scroll view, not in it: inside, its padding grows the page it measures.
  expect(screen.UNSAFE_getByType(KeyboardAvoidingView).findByType(ScrollView)).toBeTruthy();
});
