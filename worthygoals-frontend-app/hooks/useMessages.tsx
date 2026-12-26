import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Socket } from "socket.io-client";
import type { ApiMessage } from "@/models";
import { messagesService } from "@/services/messages.service";
import {
  connectMessagesSocket,
  disconnectMessagesSocket,
  emitSendMessage,
} from "@/helpers/messagesSocket";

// Failsafe only — the indicator is cleared by the mentor's messageCreated.
// Must comfortably exceed worst-case AI generation latency.
const TYPING_TIMEOUT_MS = 30000;

function upsertById(items: ApiMessage[], next: ApiMessage): ApiMessage[] {
  const idx = items.findIndex((m) => m.id === next.id);
  if (idx === -1) return [...items, next];
  const copy = items.slice();
  copy[idx] = next;
  return copy;
}

function makeClientMessageId() {
  return `cm_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

export function useMessages(conversationId?: string) {
  const [messages, setMessages] = useState<ApiMessage[]>([]);
  const [loading, setLoading] = useState(false);
  // The history has arrived at least once, so no messages means a new chat.
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isMentorTyping, setIsMentorTyping] = useState(false);

  const socketRef = useRef<Socket | null>(null);
  const loadFailedRef = useRef(false);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSendRef = useRef(
    new Map<
      string,
      {
        resolve: (msg: ApiMessage) => void;
        reject: (err: Error) => void;
        timeoutId: any;
      }
    >()
  );

  const clearTypingTimeout = useCallback(() => {
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
    }
  }, []);

  const canRun = useMemo(() => Boolean(conversationId), [conversationId]);

  // The server has this message: the send it answers is done.
  const settleSend = useCallback((msg: ApiMessage) => {
    if (msg.role !== "user" || !msg.clientMessageId) return;
    const pending = pendingSendRef.current.get(msg.clientMessageId);
    if (!pending) return;
    clearTimeout(pending.timeoutId);
    pendingSendRef.current.delete(msg.clientMessageId);
    pending.resolve(msg);
  }, []);

  const refresh = useCallback(async () => {
    if (!conversationId) return;

    setLoading(true);
    setError(null);
    loadFailedRef.current = false;
    const typing = typingTimeoutRef.current;
    try {
      const data = await messagesService.list({ conversationId });
      data.forEach(settleSend);
      // The reply came while we were away; its messageCreated never will.
      // Typing that began since is for a newer message than this page holds.
      if (
        data[data.length - 1]?.role === "mentor" &&
        typingTimeoutRef.current === typing
      ) {
        clearTypingTimeout();
        setIsMentorTyping(false);
      }
      // Merged, not replaced: a live message can land while this loads, and
      // the list is only the latest page.
      setMessages((prev) =>
        data
          .reduce(
            upsertById,
            prev.filter((m) => m.conversationId === conversationId)
          )
          .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      );
      setLoaded(true);
    } catch (e: any) {
      loadFailedRef.current = true;
      setError(e?.message ?? "Failed to load messages");
    } finally {
      setLoading(false);
    }
  }, [conversationId, settleSend, clearTypingTimeout]);

  const sendText = useCallback(
    async (text: string, clientMessageId?: string) => {
      if (!conversationId) throw new Error("conversationId is required");

      const socket = socketRef.current;
      const cmid = clientMessageId ?? makeClientMessageId();

      // Preferred path: WebSocket send + receive via messageCreated.
      if (socket?.connected) {
        return await new Promise<ApiMessage>((resolve, reject) => {
          const timeoutId = setTimeout(() => {
            pendingSendRef.current.delete(cmid);
            reject(new Error("Timed out sending message"));
          }, 15000);

          pendingSendRef.current.set(cmid, { resolve, reject, timeoutId });

          emitSendMessage(
            socket,
            { conversationId, text, clientMessageId: cmid },
            (ack: any) => {
              // We resolve on the messageCreated event (so UI stays consistent).
              if (ack && ack.ok === false) {
                const pending = pendingSendRef.current.get(cmid);
                if (pending) {
                  clearTimeout(pending.timeoutId);
                  pendingSendRef.current.delete(cmid);
                }
                reject(new Error(ack?.error ?? "Failed to send message"));
              }
            }
          );
        });
      }

      // Fallback: REST still works if realtime is down.
      const saved = await messagesService.sendTextMessage({
        conversationId,
        text,
        clientMessageId: cmid,
      });
      setMessages((prev) => upsertById(prev, saved));
      return saved;
    },
    [conversationId]
  );

  useEffect(() => {
    if (!canRun) return;
    refresh();
  }, [canRun, refresh]);

  useEffect(() => {
    let cancelled = false;
    // Set once a connection has existed or failed: whatever was said between
    // then and the next one never reached this socket.
    let missedMessages = false;

    async function connect() {
      if (!conversationId) return;

      try {
        const socket = await connectMessagesSocket({
          conversationId,
          handlers: {
            onMessageCreated: (msg) => {
              if (cancelled) return;
              if (!msg || msg.conversationId !== conversationId) return;

              // Mentor message arriving clears the typing indicator.
              if (msg.role === "mentor") {
                clearTypingTimeout();
                setIsMentorTyping(false);
              }

              setMessages((prev) => upsertById(prev, msg));

              settleSend(msg);
            },
            onMentorTyping: (cid) => {
              if (cancelled || cid !== conversationId) return;
              setIsMentorTyping(true);
              clearTypingTimeout();
              // Auto-clear after timeout in case the reply never arrives.
              typingTimeoutRef.current = setTimeout(() => {
                setIsMentorTyping(false);
              }, TYPING_TIMEOUT_MS);
            },
            onConnectError: () => {
              if (cancelled) return;
              missedMessages = true;
              // REST still saves messages, but only the socket path generates
              // the mentor's reply — so say so rather than go quiet.
              setError("Reconnecting to your mentor…");
            },
            onConnect: () => {
              if (cancelled) return;
              setError(null);
              if (missedMessages || loadFailedRef.current) refresh();
              missedMessages = true;
            },
            onResend: (payload) => {
              // Timed out meanwhile: the text is back in the input, and the
              // user may already have sent it again.
              if (
                socketRef.current &&
                pendingSendRef.current.has(payload.clientMessageId ?? "")
              ) {
                emitSendMessage(socketRef.current, payload);
              }
            },
            onServerException: (message) => {
              if (cancelled) return;
              // The reply is not coming — stop pretending the mentor is
              // composing one, and say why.
              clearTypingTimeout();
              setIsMentorTyping(false);
              setError(message);

              // Any send still waiting on an ack will never get one.
              for (const [key, pending] of pendingSendRef.current.entries()) {
                clearTimeout(pending.timeoutId);
                pending.reject(new Error(message));
                pendingSendRef.current.delete(key);
              }
            },
          },
        });

        if (cancelled) {
          disconnectMessagesSocket(socket, conversationId);
          return;
        }
        socketRef.current = socket;
      } catch (err: any) {
        if (cancelled) return;
        setError(err?.message ?? "Realtime connection failed");
      }
    }

    if (conversationId) {
      connect();
    }

    return () => {
      cancelled = true;
      clearTypingTimeout();

      // Reject any pending sends for this conversation.
      for (const [key, pending] of pendingSendRef.current.entries()) {
        clearTimeout(pending.timeoutId);
        pending.reject(new Error("Socket disconnected"));
        pendingSendRef.current.delete(key);
      }

      const socket = socketRef.current;
      socketRef.current = null;

      if (socket && conversationId) {
        disconnectMessagesSocket(socket, conversationId);
      }
    };
  }, [conversationId, clearTypingTimeout, refresh, settleSend]);

  return {
    messages,
    loading,
    loaded,
    error,
    isMentorTyping,
    refresh,
    sendText,
  };
}
