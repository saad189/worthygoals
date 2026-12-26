/** The help lines could only be read: somebody in crisis had to type the number. */
import React from 'react';
import { Linking } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import CrisisResources from '../CrisisResources';

it.each([
  ['Call 9 8 8', 'tel:988'],
  ['Text HOME to 7 4 1 7 4 1', 'sms:741741'],
  ['Open findahelpline.com', 'https://findahelpline.com'],
])('"%s" opens %s, and a phone that cannot does not throw', async (name, url) => {
  const openURL = jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no handler'));
  render(<CrisisResources text="The server's words." />);
  expect(screen.getByText("The server's words.")).toBeTruthy();
  await act(async () => fireEvent.press(screen.getByRole('link', { name })));
  expect(openURL.mock.calls).toEqual([[url]]);
  openURL.mockRestore();
});
