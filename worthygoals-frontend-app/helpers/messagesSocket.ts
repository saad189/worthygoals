import { io, Socket } from "socket.io-client";
import config from "@/constants/Config";
import Storage from "@/helpers/SecureStorageUtil";
import { ACCESS_TOKEN } from "@/constants";
import { decodeJwtToken, isTimeNearExpiry } from "@/helpers/JwtHelper";
import { refreshAccessToken } from "@/services/api.service";
import type { ApiMessage } from "@/models";

export type SendPayload = {
  conversationId: string;
  text: string;
  clientMessageId?: string;
};

export type MessagesSocketHandlers = {
  onMessageCreated?: (msg: ApiMessage) => void;
  onMentorTyping?: (conversationId: string) => void;
  onConnectError?: (err: any) => void;
  /** In the conversation's room: live messages arrive from here on. */
  onConnect?: () => void;
  /** Refused with an expired token, never saved; the socket now has a fresh one. */
  onResend?: (payload: SendPayload) => void;
  /** A server-side error on this socket (see the `exception` listener below). */
  onServerException?: (message: string) => void;
};

export async function connectMessagesSocket(params: {
  conversationId: string;
  handlers?: MessagesSocketHandlers;
}): Promise<Socket> {
  if (!(await Storage.getItem(ACCESS_TOKEN))) {
    throw new Error("Missing access token");
  }

  const socket = io(`${config.apiUrl}/messages`, {
    transports: ["websocket"],
    // A function, so every reconnect sends a live token. A fixed object
    // replayed the token from first connect, which expires within the hour;
    // the stored one is just as dead after an hour with the phone locked.
    auth: (cb) => {
      liveToken()
        .then((token) => (token ? cb({ token }) : endSession()))
        .catch(() => cb({}));
    },
  });

  // The server checks the handshake token on every message, and a connected
  // socket can't swap it: once it expires, only a new handshake helps.
  let recovery: "idle" | "refreshing" | "rejoining" = "idle";
  let refused: SendPayload[] = [];

  // No session left. refreshAccessToken has already emitted "logout" if the
  // server refused the refresh token; stop here rather than reconnect forever.
  const endSession = () => {
    socket.disconnect();
    params.handlers?.onServerException?.(
      "Session expired, please log in again."
    );
  };

  const recover = async () => {
    recovery = "refreshing";
    const token = await refreshAccessToken().catch(() => undefined);
    // Closed while refreshing (the user left the chat): stay closed.
    if (!socket.active) return;
    if (token === null) return endSession();
    recovery = "rejoining";
    // ponytail: a send whose refusal is still on the wire here is not resent;
    // it times out and the text returns to the input. Hold sends while
    // refreshing if that ever shows up.
    socket.disconnect().connect();
  };

  socket.on("connect", () => {
    socket.emit(
      "joinConversation",
      { conversationId: params.conversationId },
      () => {
        recovery = "idle";
        params.handlers?.onConnect?.();
        // Only once in the room, or the echo would be missed.
        for (const payload of refused.splice(0)) {
          params.handlers?.onResend?.(payload);
        }
      }
    );
  });

  socket.on("messageCreated", (msg: ApiMessage) => {
    params.handlers?.onMessageCreated?.(msg);
  });

  socket.on("mentorTyping", (data: { conversationId: string }) => {
    params.handlers?.onMentorTyping?.(data?.conversationId);
  });

  socket.on("connect_error", (err: any) => {
    params.handlers?.onConnectError?.(err);
  });

  // Nest emits every gateway error as an `exception` event. Nothing in the app
  // listened, so socket.io discarded them: a QuotaExceededException — routine
  // on the 20/day free tier — left the typing indicator running for 30s and
  // then silence, indistinguishable from the app being broken.
  socket.on("exception", (err: any) => {
    let message =
      typeof err === "string"
        ? err
        : (err?.message ?? "Your mentor could not reply just now.");

    if (message === "Unauthorized") {
      if (recovery !== "rejoining") {
        // Resend only what the server names as refused (Nest's `cause`): it
        // does not dedupe clientMessageId, so resending a message it already
        // saved would post it twice. The guard refuses before saving.
        if (err?.cause?.pattern === "send_message") refused.push(err.cause.data);
        if (recovery === "idle") void recover();
        return;
      }
      // Refused again with a fresh token: give up. The next send may retry.
      recovery = "idle";
      refused = [];
      message = "Your mentor could not reply just now.";
    }
    params.handlers?.onServerException?.(message);
  });

  return socket;
}

/** The stored access token, refreshed first if it is about to expire. */
async function liveToken(): Promise<string | null> {
  const token = await Storage.getItem(ACCESS_TOKEN);
  if (!token) return null;
  return isTimeNearExpiry(decodeJwtToken(token).exp)
    ? refreshAccessToken()
    : token;
}

export function disconnectMessagesSocket(
  socket: Socket,
  conversationId: string
) {
  try {
    socket.emit("leaveConversation", { conversationId });
  } catch {
    // ignore
  }
  socket.disconnect();
}

export function emitSendMessage(
  socket: Socket,
  payload: SendPayload,
  // Always a function: socket.io sends a trailing undefined as a second
  // argument, and the server then rejects the payload as an array.
  ack: (ack: any) => void = () => {}
) {
  socket.emit("send_message", payload, ack);
}
