/** The chosen card's border is thicker: what it adds comes off the padding, or everything below moves. */
import React from 'react';
import { StyleSheet, ViewStyle } from 'react-native';
import { render, screen } from '@testing-library/react-native';

import Card from '../Card';

const styles = StyleSheet.create({ padded: { padding: 12 } });

const SIDES = ['Top', 'Bottom', 'Left', 'Right'] as const;
/** Border and padding together, on each side. */
const frame = (selected: boolean, style?: ViewStyle) => {
  render(
    <Card selected={selected} style={style} onPress={() => undefined} accessibilityLabel="card">
      {null}
    </Card>,
  );
  const s = StyleSheet.flatten(screen.getByLabelText('card').props.style);
  return SIDES.map((side) => {
    const axis = side === 'Top' || side === 'Bottom' ? 'paddingVertical' : 'paddingHorizontal';
    return (s[`padding${side}`] ?? s[axis] ?? s.padding) + s.borderWidth;
  });
};

it.each<[string, ViewStyle | undefined, number[]]>([
  ['its own', undefined, [20, 20, 20, 20]],
  ['a number', { padding: 12 }, [12, 12, 12, 12]],
  ['a stylesheet in a list', [styles.padded, { flex: 1 }] as unknown as ViewStyle, [12, 12, 12, 12]],
  ['by axis', { paddingHorizontal: 16, paddingVertical: 8 }, [8, 8, 16, 16]],
])('keeps its size when chosen, with %s padding', (_what, style, sizes) => {
  expect(frame(false, style)).toEqual(sizes);
  expect(frame(true, style)).toEqual(sizes);
});
