/**
 * The chat opened in the middle of a long history and stopped short of a new
 * reply, because it scrolled to the end by hand. The list is inverted now, so
 * its data has to run newest first. A new chat was a blank screen.
 */
import React from 'react';
import { FlatList, StyleSheet, TouchableOpacity } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import ChatViewScreen from '../chat-view-screen';

jest.mock('expo-router', () => ({
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
}));
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useRoute: () => ({ params: { chatData: { id: 'c1', name: 'Goggs', mentorId: 3 } } }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('@/services/conversations.service', () => ({
  __esModule: true,
  default: { markRead: jest.fn().mockResolvedValue(undefined) },
}));

const mockSendText = jest.fn().mockResolvedValue({});
let mockChat: Record<string, unknown> = {};
jest.mock('@/hooks/useMessages', () => ({
  useMessages: () => ({
    messages: [],
    loading: false,
    loaded: true,
    error: null,
    isMentorTyping: false,
    sendText: mockSendText,
    ...mockChat,
  }),
}));

const EMPTY = 'Say something to Goggs.';
const message = (id: string, role: string) => ({
  id,
  role,
  text: id,
  createdAt: '2026-12-26T10:00:00.000Z',
});

beforeEach(() => {
  mockChat = {};
  mockSendText.mockClear();
});

it('starts at the newest message, with the typing dots below it', () => {
  mockChat = {
    messages: [message('first', 'user'), message('second', 'mentor'), message('third', 'user')],
    isMentorTyping: true,
  };
  render(<ChatViewScreen />);
  const list = screen.UNSAFE_getByType(FlatList).props;
  expect(list.inverted).toBe(true);
  expect(list.data.map((m: { id: string }) => m.id)).toEqual(['third', 'second', 'first']);
  expect(list.ListHeaderComponent).toBeTruthy();
  expect(screen.getByLabelText('Mentor is typing')).toBeTruthy();
  expect(screen.queryByText(EMPTY)).toBeNull();
});

it('invites the first message only once the history is known to be empty', () => {
  render(<ChatViewScreen />);
  expect(screen.getByText(EMPTY)).toBeTruthy();
  // iOS would keep the place of this line, and the first message jumped.
  const held = () => screen.UNSAFE_getByType(FlatList).props.maintainVisibleContentPosition;
  expect(held()).toBeUndefined();
  mockChat = { messages: [message('first', 'user')] };
  screen.rerender(<ChatViewScreen />);
  expect(held()).toBeTruthy();

  // Loading, then failed: the error may be gone by now, cleared by the socket.
  mockChat = { loading: true, loaded: false };
  screen.rerender(<ChatViewScreen />);
  expect(screen.queryByText(EMPTY)).toBeNull();
  mockChat = { loaded: false };
  screen.rerender(<ChatViewScreen />);
  expect(screen.queryByText(EMPTY)).toBeNull();
});

it('dims Send until there is something to send, and sending goes to the newest message', async () => {
  const scroll = jest.spyOn(FlatList.prototype, 'scrollToOffset');
  render(<ChatViewScreen />);
  const send = () => screen.getByLabelText('Send message');
  // The style as asked for: the fade to it runs natively, out of jest's sight.
  const opacity = () =>
    StyleSheet.flatten(screen.UNSAFE_getAllByType(TouchableOpacity).pop()!.props.style).opacity ?? 1;

  fireEvent.changeText(screen.getByLabelText('Message Goggs'), '  ');
  expect(send().props.accessibilityState.disabled).toBe(true);
  expect(opacity()).toBeLessThan(1);

  fireEvent.changeText(screen.getByLabelText('Message Goggs'), ' ran 5k ');
  expect(send().props.accessibilityState.disabled).toBe(false);
  expect(opacity()).toBe(1);

  await act(async () => void fireEvent.press(send()));
  expect(mockSendText).toHaveBeenCalledWith('ran 5k');
  expect(scroll).toHaveBeenCalledWith({ offset: 0, animated: false });

  // What the send brings is followed too, until the list is dragged.
  scroll.mockClear();
  mockChat = { messages: [message('ran 5k', 'user')] };
  screen.rerender(<ChatViewScreen />);
  expect(scroll).toHaveBeenCalledTimes(1);
  mockChat = { ...mockChat, isMentorTyping: true };
  screen.rerender(<ChatViewScreen />);
  expect(scroll).toHaveBeenCalledTimes(2);

  fireEvent(screen.UNSAFE_getByType(FlatList), 'scrollBeginDrag');
  mockChat = { messages: [message('ran 5k', 'user'), message('good', 'mentor')] };
  screen.rerender(<ChatViewScreen />);
  expect(scroll).toHaveBeenCalledTimes(2);
});
