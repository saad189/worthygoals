/** The row's own label replaces what is in it: VoiceOver never said a chat was unread, or when it was. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';

import conversationsService from '@/services/conversations.service';
import ChatListScreen from '../chat-list-screen';

jest.mock('expo-router', () => {
  const { useEffect } = require('react');
  return {
    router: { navigate: jest.fn() },
    useNavigation: () => ({ navigate: jest.fn() }),
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});
jest.mock('@/services/conversations.service', () => ({
  __esModule: true,
  default: { getUserConversationList: jest.fn() },
}));
jest.mock('@/hooks', () => ({ useToast: () => ({ showErrorMessage: jest.fn() }) }));

it('says which chats are unread, and when', async () => {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const chat = { avatar: '', time: yesterday.toISOString() };
  jest.mocked(conversationsService.getUserConversationList).mockResolvedValue([
    { ...chat, id: 'c1', name: 'Goggs', lastMessage: 'GO.', isRead: false },
    { ...chat, id: 'c2', name: 'Lyra', lastMessage: '', isRead: true },
  ]);
  render(<ChatListScreen />);
  expect(await screen.findByLabelText('Chat with Goggs, unread, Yesterday. GO.')).toBeTruthy();
  expect(screen.getByLabelText('Chat with Lyra, Yesterday. No messages yet')).toBeTruthy();
});
