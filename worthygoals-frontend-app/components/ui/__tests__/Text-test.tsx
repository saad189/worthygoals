/** Dec 26 QA: form errors in the fill's rust were 3.4:1 on the dark background. */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';

import { Colors } from '@/constants/Colors';
import Text from '../Text';

jest.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'dark' }));

// contrast-test holds textAccent to 4.5:1.
it('writes danger in the accent made for text', () => {
  render(<Text color="dangerColor">Wrong password.</Text>);
  expect(StyleSheet.flatten(screen.getByText('Wrong password.').props.style).color).toBe(
    Colors.dark.textAccent,
  );
});
