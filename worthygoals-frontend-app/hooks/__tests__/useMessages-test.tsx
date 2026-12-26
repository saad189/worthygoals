/**
 * An open chat outlives its access token. The server checks the handshake
 * token on every message, so the socket has to be reopened with a fresh one,
 * and whatever was missed while it was down has to be loaded.
 *
 * The hook and helpers/messagesSocket run for real against a fake socket.
 */
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { io } from 'socket.io-client';
import Storage from '@/helpers/SecureStorageUtil';
import { refreshAccessToken } from '@/services/api.service';
import { messagesService } from '@/services/messages.service';
import type { ApiMessage } from '@/models';
import { useMessages } from '../useMessages';

jest.mock('socket.io-client', () => ({ io: jest.fn() }));
jest.mock('@/services/api.service', () => ({
  __esModule: true,
  default: {},
  refreshAccessToken: jest.fn(),
}));
jest.mock('@/services/messages.service', () => ({
  messagesService: { list: jest.fn(), sendTextMessage: jest.fn() },
}));
jest.mock('@/helpers/SecureStorageUtil', () => ({
  __esModule: true,
  default: { getItem: jest.fn() },
}));

const CONV = 'conv-1';
const SENT = 'send_message';
const JOIN = 'joinConversation';
const mockRefresh = refreshAccessToken as jest.Mock;
const mockList = messagesService.list as jest.Mock;
const mockStored = Storage.getItem as jest.Mock;

const jwt = (secondsLeft: number) => {
  const body = { exp: Math.floor(Date.now() / 1000) + secondsLeft };
  return `h.${Buffer.from(JSON.stringify(body)).toString('base64')}.s`;
};

const message = (id: string, over: Partial<ApiMessage> = {}): ApiMessage => ({
  id,
  conversationId: CONV,
  role: 'mentor',
  text: id,
  clientMessageId: null,
  createdAt: `2026-12-26T10:00:0${id.slice(-1)}.000Z`,
  ...over,
});

class FakeSocket {
  connected = false;
  active = true;
  emitted: { event: string; data: any; ack?: (r: unknown) => void }[] = [];
  private listeners: Record<string, (arg?: any) => void> = {};
  connect = jest.fn(() => {
    this.active = true;
    return this;
  });
  disconnect = jest.fn(() => {
    this.active = false;
    this.connected = false;
    return this;
  });
  on = (event: string, fn: (arg?: any) => void) => {
    this.listeners[event] = fn;
  };
  emit = (event: string, data: any, ack?: (r: unknown) => void) => {
    this.emitted.push({ event, data, ack });
  };
  sent = (event: string) => this.emitted.filter((e) => e.event === event);

  /** Something arriving from the server. */
  receive = (event: string, arg?: any) =>
    act(async () => this.listeners[event](arg));
  open = () => {
    this.connected = true;
    return this.receive('connect');
  };
  /** The server accepting the latest join. */
  joined = () => act(async () => this.sent(JOIN).pop()?.ack?.({ ok: true }));
  /** The guard refusing a message, in the shape Nest sends. */
  refuse = (event: string) =>
    this.receive('exception', {
      status: 'error',
      message: 'Unauthorized',
      cause: { pattern: event, data: this.sent(event).pop()?.data },
    });
}

let socket: FakeSocket;

async function openChat() {
  const { result, unmount } = renderHook(() => useMessages(CONV));
  await waitFor(() => expect(io).toHaveBeenCalled());
  await act(async () => undefined);
  await socket.open();
  await socket.joined();
  return { result, unmount };
}

beforeEach(() => {
  jest.clearAllMocks();
  socket = new FakeSocket();
  (io as jest.Mock).mockReturnValue(socket);
  mockStored.mockResolvedValue(jwt(3600));
  mockRefresh.mockResolvedValue('fresh');
  mockList.mockResolvedValue([]);
});

describe('expired access token', () => {
  it('reconnects with a fresh token and resends the refused message, silently', async () => {
    const { result } = await openChat();
    let sent!: Promise<ApiMessage>;
    act(() => {
      sent = result.current.sendText('hello');
    });
    const [{ data: original }] = socket.sent(SENT);

    await socket.refuse(SENT);
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    await socket.open();
    // Not before the join: the echo goes to the room.
    expect(socket.sent(SENT)).toHaveLength(1);
    await socket.joined();

    expect(socket.sent(SENT).map((e) => e.data)).toEqual([original, original]);
    // Without one the real server receives [payload, null] and rejects it.
    expect(socket.sent(SENT)[1].ack).toBeInstanceOf(Function);
    await socket.receive(
      'messageCreated',
      message('m1', { role: 'user', clientMessageId: original.clientMessageId }),
    );
    await expect(sent).resolves.toMatchObject({ id: 'm1' });
    expect(result.current.error).toBeNull();
  });

  it('does not resend a message the server did not refuse', async () => {
    const { result } = await openChat();
    act(() => {
      result.current.sendText('already saved').catch(() => undefined);
      result.current.sendText('refused').catch(() => undefined);
    });

    await socket.refuse(SENT); // the latest one
    await socket.open();
    await socket.joined();

    expect(socket.sent(SENT).map((e) => e.data.text)).toEqual([
      'already saved',
      'refused',
      'refused',
    ]);
  });

  it('gives up after one reconnect when the fresh token is refused too', async () => {
    const { result } = await openChat();
    let failure: Error | undefined;
    act(() => {
      result.current.sendText('hello').catch((e) => (failure = e));
    });

    await socket.refuse(SENT);
    await socket.open();
    await socket.refuse(JOIN);

    expect(socket.connect).toHaveBeenCalledTimes(1);
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(failure).toBeDefined();
    expect(result.current.error).toBeTruthy();
  });

  it('stops for good when the session itself is over', async () => {
    mockRefresh.mockResolvedValue(null);
    const { result } = await openChat();
    let failure: Error | undefined;
    act(() => {
      result.current.sendText('hello').catch((e) => (failure = e));
    });

    await socket.refuse(SENT);

    expect(socket.active).toBe(false);
    expect(socket.connect).not.toHaveBeenCalled();
    expect(failure).toBeDefined();
  });

  it('stays closed when the user leaves the chat during the refresh', async () => {
    let finish!: (token: string) => void;
    mockRefresh.mockReturnValue(new Promise((r) => (finish = r)));
    const { unmount } = await openChat();
    await socket.refuse(JOIN);

    unmount();
    await act(async () => finish('fresh'));

    expect(socket.connect).not.toHaveBeenCalled();
  });

  it('refreshes an expired stored token before the handshake', async () => {
    await openChat();
    const { auth } = (io as jest.Mock).mock.calls[0][1];
    const handshake = () => new Promise((resolve) => auth(resolve));

    const valid = await mockStored();
    await expect(handshake()).resolves.toEqual({ token: valid });
    expect(mockRefresh).not.toHaveBeenCalled();

    mockStored.mockResolvedValue(jwt(-10));
    await expect(handshake()).resolves.toEqual({ token: 'fresh' });

    // Refresh token dead: no handshake at all, and no further attempts.
    mockRefresh.mockResolvedValue(null);
    const cb = jest.fn();
    await act(async () => auth(cb));
    expect(cb).not.toHaveBeenCalled();
    expect(socket.active).toBe(false);
  });
});

describe('reconnect', () => {
  it('loads what was missed, keeping live messages, order and duplicates out', async () => {
    mockList.mockResolvedValue([message('m1')]);
    const { result } = await openChat();
    expect(mockList).toHaveBeenCalledTimes(1); // first connect adds no reload

    // m3 lands live while the reload, which was read before it, is in flight.
    let finish!: (page: ApiMessage[]) => void;
    mockList.mockReturnValue(new Promise((r) => (finish = r)));
    await socket.open();
    await socket.joined();
    await socket.receive('messageCreated', message('m3'));
    await act(async () => finish([message('m1'), message('m2')]));

    expect(result.current.messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('settles a send whose echo was lost with the connection', async () => {
    const { result } = await openChat();
    let sent!: Promise<ApiMessage>;
    act(() => {
      sent = result.current.sendText('hello');
    });
    const { clientMessageId } = socket.sent(SENT)[0].data;

    mockList.mockResolvedValue([message('m1', { role: 'user', clientMessageId })]);
    await socket.open();
    await socket.joined();

    await expect(sent).resolves.toMatchObject({ id: 'm1' });
  });

  it('drops the typing indicator once the missed reply is loaded', async () => {
    const { result } = await openChat();
    await socket.receive('mentorTyping', { conversationId: CONV });
    expect(result.current.isMentorTyping).toBe(true);

    mockList.mockResolvedValue([message('m1')]);
    await socket.open();
    await socket.joined();

    expect(result.current.isMentorTyping).toBe(false);
  });

  it('keeps the indicator for a reply that started while the reload was loading', async () => {
    const { result } = await openChat();
    let finish!: (page: ApiMessage[]) => void;
    mockList.mockReturnValue(new Promise((r) => (finish = r)));
    await socket.open();
    await socket.joined();

    // The resent message is being answered; the page was read before it.
    await socket.receive('mentorTyping', { conversationId: CONV });
    await act(async () => finish([message('m1')]));

    expect(result.current.isMentorTyping).toBe(true);
  });
});

it('loads the history again on connecting when the first load failed', async () => {
  // Connecting clears the error, so without a second try the chat stayed blank.
  mockList.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([message('m1')]);
  const first = await openChat();
  expect(first.result.current).toMatchObject({ loaded: true, error: null });
  expect(first.result.current.messages.map((m) => m.id)).toEqual(['m1']);
  first.unmount();

  mockList.mockClear().mockRejectedValue(new Error('offline'));
  const second = await openChat();
  expect(second.result.current).toMatchObject({ loading: false, loaded: false, error: 'offline' });
  second.unmount();

  mockList.mockClear().mockResolvedValue([]);
  const third = await openChat();
  expect(third.result.current.loaded).toBe(true);
  expect(mockList).toHaveBeenCalledTimes(1);
  third.unmount();
});
