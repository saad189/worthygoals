/** What both answer sheets share: the scroll guard, and what VoiceOver finds. */
import React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import { Text, View } from 'react-native';

import AnswerSheet, { once } from '../AnswerSheet';

let mockSheet: { onAnimate: (from: number, to: number) => void; onClose: () => void };
jest.mock('@gorhom/bottom-sheet', () => {
  const { ScrollView } = require('react-native');
  return {
    __esModule: true,
    default: (p: typeof mockSheet & { children: unknown }) => {
      mockSheet = p;
      return p.children;
    },
    BottomSheetScrollView: ScrollView,
    BottomSheetBackdrop: () => null,
  };
});

// iOS stops short of an offset past the end and sends a scroll event from inside
// scrollTo; answering that one with scrollTo again closed the app (Dec 26 QA).
it('puts the content back once per scroll event, not from inside itself', () => {
  const context = {};
  const event = { contentOffset: { x: 0, y: 0 } } as never;
  const putBack = jest.fn();
  const guarded = once(putBack)!;
  putBack.mockImplementation(() => guarded(event, context));
  guarded(event, context);
  expect(putBack).toHaveBeenCalledTimes(1);
  guarded(event, context);
  expect(putBack).toHaveBeenCalledTimes(2);
});

it('is all VoiceOver finds while open, and nothing of it while closed', () => {
  render(
    <View>
      <Text>the page behind</Text>
      <AnswerSheet height="72%" view="pick" keepEnd={false} onClose={jest.fn()}>
        <Text>Which one is it?</Text>
      </AnswerSheet>
    </View>,
  );
  const found = () => [
    !!screen.queryByText('the page behind'),
    !!screen.queryByText('Which one is it?'),
  ];
  expect(found()).toEqual([true, false]);
  // iOS reads this one; the query above is satisfied by Android's as well.
  expect(screen.UNSAFE_getByProps({ accessibilityElementsHidden: true })).toBeTruthy();
  act(() => mockSheet.onAnimate(-1, 0));
  expect(found()).toEqual([false, true]);
  // On its way down it can still come back, with the resources or caught by the
  // finger, and gorhom says nothing about that: it never got to closed.
  act(() => mockSheet.onAnimate(0, -1));
  expect(found()).toEqual([false, true]);
  act(() => mockSheet.onClose());
  expect(found()).toEqual([true, false]);
});
