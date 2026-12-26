import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  Dimensions,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";

import { ConversationDetail, ConversationMessage } from "@/models";
import { useNavigation } from "expo-router";
import { StackNavigationProp } from "@react-navigation/stack";
import { ParamListBase, useRoute } from "@react-navigation/native";
import { useMessages } from "@/hooks/useMessages";
import conversationsService from "@/services/conversations.service";
import { StatusBar } from "expo-status-bar";
import { mapTime } from "@/helpers/TimeMapper";
import { ROUTE_NAMES } from "@/constants";
import { personaByName } from "@/constants/Personalities";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTheme } from "@/hooks/useAppTheme";
import { MentorAvatar, Text as UIText, TextInput } from "@/components/ui";
import TypingIndicator from "@/components/Common/TypingIndicator";
import Skeleton from "@/components/Common/Skeleton";

const { height, width } = Dimensions.get("window");

export default function ChatViewScreen() {
  // `?? {}`: a worthygoals:// deep link with no params threw on destructure.
  const { chatData } = ((useRoute() as any).params ?? {}) as any;

  // Recover the personality from the conversation name → its identity colour +
  // bubble shape tint the whole thread (§F per-mentor theming / Hi-Fi §1).
  const persona = personaByName(chatData?.name);
  const { colors, accent, bubbleRadius, isDark } = useAppTheme(persona.slug);

  const navigation = useNavigation<StackNavigationProp<ParamListBase>>();
  const [chatDetail, setChatDetail] = useState<ConversationDetail>(chatData);
  const [inputText, setInputText] = useState<string>("");
  const chatListRef = useRef<FlatList<ConversationMessage>>(null);
  // From sending until the list is dragged: keep the newest in view.
  const followingRef = useRef(false);

  const {
    messages: apiMessages,
    sendText,
    loading: messagesLoading,
    loaded: messagesLoaded,
    isMentorTyping,
    error: chatError,
  } = useMessages(chatDetail?.id);
  const [sendError, setSendError] = useState<string | null>(null);

  // Newest first: the list is inverted, so it opens on the newest message.
  const messages = (apiMessages ?? []).map((m): ConversationMessage => ({
    id: m.id,
    type: "text",
    content: m.text ?? "",
    time: m.createdAt,
    isRead: true,
    senderId: m.role === "user" ? "user" : "coach",
    recepientType: m.role === "user" ? "mentor" : "user",
  })).reverse();

  const lastMessageId = messages[0]?.id ?? null;
  // On screen = read, including a reply that lands while it's open. Best
  // effort: a failure only leaves the dot until the next visit.
  useEffect(() => {
    if (chatDetail?.id) conversationsService.markRead(chatDetail.id).catch(() => {});
  }, [chatDetail?.id, lastMessageId]);
  // The sent message, the typing dots and the reply (a crisis reply at once)
  // can land mid-scroll. The list then takes the sender for somebody reading
  // further up and stops, with the reply out of sight below.
  useEffect(() => {
    if (followingRef.current) chatListRef.current?.scrollToOffset({ offset: 0 });
  }, [lastMessageId, isMentorTyping]);

  const updateChat = () => {
    setChatDetail((prev) => prev);
  };
  useEffect(() => {
    updateChat();
  }, []);

  const insets = useSafeAreaInsets();
  const dynamicStyles = useMemo(() => StyleSheet.create({
    header: {
      height: height * 0.08,
      backgroundColor: colors.surface,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 15,
    },
    headerTitle: {
      color: colors.text,
      fontSize: 17,
      fontWeight: "500",
    },
    messageLeft: {
      alignSelf: "flex-start",
      backgroundColor: colors.bubbleOther,
      // mentor identity: a colour bar down the left edge + the mentor's bubble shape
      borderLeftWidth: 3,
      borderLeftColor: accent,
      borderRadius: bubbleRadius,
    },
    messageRight: {
      alignSelf: "flex-end",
      backgroundColor: colors.bubbleSelf,
    },
    messageTextSelf: {
      color: colors.bubbleSelfText,
      fontSize: 14,
      marginBottom: 4,
    },
    messageTextOther: {
      color: colors.bubbleOtherText,
      fontSize: 14,
      marginBottom: 4,
    },
    messageTimeSelf: {
      fontSize: 12,
      alignSelf: "flex-end",
      position: "relative",
      paddingTop: 4,
      right: -12,
      color: "rgba(255, 255, 255, 0.7)",
    },
    messageTimeOther: {
      fontSize: 12,
      alignSelf: "flex-end",
      position: "relative",
      paddingTop: 4,
      right: -12,
      color: colors.textMuted,
    },
    mediaTime: {
      position: "absolute",
      bottom: 8,
      right: 8,
      color: colors.textMuted,
    },
    goalsCardText: {
      color: colors.textWhite,
      fontSize: 15,
      marginBottom: 4,
    },
    inputContainer: {
      backgroundColor: colors.surface,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
      // Not a margin: the line above would start further in than it ends.
      paddingLeft: 16,
      paddingRight: 8,
      paddingVertical: 6,
      paddingBottom: 6 + insets.bottom,
    },
    input: {
      flex: 1,
      maxHeight: 100,
      paddingHorizontal: 12,
      paddingVertical: 8,
      fontSize: 15,
      backgroundColor: colors.canvas,
      color: colors.text,
      borderRadius: 20,
      marginRight: 8,
    },
    sendButton: {
      backgroundColor: accent,
      borderRadius: 20,
      width: 40,
      height: 40,
      alignItems: "center",
      justifyContent: "center",
      alignSelf: "flex-end",
    },
  }), [colors, accent, bubbleRadius, insets.bottom]);

  const renderMessage = ({
    item,
    index,
  }: {
    item: ConversationMessage;
    index: number;
  }) => {
    const isCurrentUser = item.senderId === "user";
    const isLastMessage = index === 0;

    let shouldAddMargin =
      !isLastMessage && messages[index - 1].senderId !== item.senderId;

    const isMedia = ["image", "audio", "video"].includes(item.type);

    const isGoalsCard =
      item.type === "text" && item.content.toLowerCase().includes("goals #01");

    if (isGoalsCard) {
      return (
        <View style={[staticStyles.goalsCardContainer, staticStyles.messageLeft]}>
          <LinearGradient
            colors={[colors.goalsChatGradientStart, colors.goalsChatGradientEnd]}
            style={staticStyles.goalsCardGradient}
          >
            <Text style={dynamicStyles.goalsCardText}>{item.content}</Text>
            <Text style={[dynamicStyles.mediaTime]}>
              {mapTime(new Date(item.time))}
            </Text>
          </LinearGradient>
        </View>
      );
    }

    return (
      <View
        style={[
          staticStyles.messageContainer,
          isCurrentUser ? dynamicStyles.messageRight : dynamicStyles.messageLeft,
          isMedia && staticStyles.mediaStyle,
          shouldAddMargin && !isMedia && { marginBottom: 10 },
        ]}
      >
        {item.type === "text" && (
          <Text style={isCurrentUser ? dynamicStyles.messageTextSelf : dynamicStyles.messageTextOther}>
            {item.content}
          </Text>
        )}

        {item.type === "image" && (
          <TouchableOpacity
            onPress={() => {
              navigation.navigate(ROUTE_NAMES.CHAT.IMAGE_VIEWER, {
                imageUri: item.content,
                tag: `${item.id}-tag`,
              });
            }}
            style={{ minWidth: 150, minHeight: 150 }}
            accessibilityRole="imagebutton"
            accessibilityLabel="Open image"
          >
            <Animated.Image
              source={{ uri: item.content }}
              resizeMode="cover"
              style={staticStyles.imageMessage}
            />
          </TouchableOpacity>
        )}

        {(item.type === "audio" || item.type === "video") && (
          <Text style={isCurrentUser ? dynamicStyles.messageTextSelf : dynamicStyles.messageTextOther}>
            {item.type.toUpperCase()} message: {item.content}
          </Text>
        )}
        <Text
          style={[
            isCurrentUser ? dynamicStyles.messageTimeSelf : dynamicStyles.messageTimeOther,
            isMedia ? dynamicStyles.mediaTime : null,
          ]}
        >
          {mapTime(new Date(item.time))}
        </Text>
      </View>
    );
  };

  const handleSend = async () => {
    const text = inputText.trim();
    if (!text) return;

    setInputText("");
    setSendError(null);
    followingRef.current = true;
    chatListRef.current?.scrollToOffset({ offset: 0, animated: false });

    try {
      await sendText(text);
    } catch (e) {
      // Nothing surfaced this before: the typed message vanished with no
      // error. Put it back so the user can retry, and say what happened.
      setInputText((current) => current || text);
      setSendError((e as Error)?.message || "Couldn't send. Try again.");
    }
  };
  const bannerMessage = sendError ?? chatError;

  return (
    <KeyboardAvoidingView
      style={[staticStyles.keyboardAvoiding, { paddingTop: insets.top, backgroundColor: colors.background }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      // The bar's home-indicator padding slides under the open keyboard.
      keyboardVerticalOffset={-insets.bottom}
    >
      <StatusBar style={isDark ? "light" : "dark"} />
      <View style={dynamicStyles.header}>
        <TouchableOpacity
          onPress={navigation.goBack}
          style={{ marginLeft: 5 }}
          accessibilityLabel="Go back"
          accessibilityRole="button"
        >
          <Ionicons name="arrow-back" size={24} color={colors.text} />
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() => {
            navigation.navigate(ROUTE_NAMES.MENTORS.self, {
              screen: ROUTE_NAMES.MENTORS.MENTOR_DETAIL_SCREEN,
              params: { mentorId: chatDetail.mentorId },
            });
          }}
          style={staticStyles.profileImageWrapper}
          accessibilityRole="button"
          accessibilityLabel={`${chatDetail.name}, ${persona.role}. Open mentor profile`}
        >
          <MentorAvatar mentor={persona.slug} size={38} style={{ marginHorizontal: 8 }} />
          <View>
            <UIText variant="label">{chatDetail.name}</UIText>
            <UIText variant="eyebrow">{persona.role}</UIText>
          </View>
        </TouchableOpacity>

        {/* A "⋮" that did nothing on press used to sit here: a focusable,
            unnamed control with no action. Removed until it has a menu. */}
      </View>

      {messagesLoading && messages.length === 0 ? (
        <View style={[staticStyles.chatList, { paddingHorizontal: 16, paddingTop: 16 }]}>
          <Skeleton height={40} width="65%" radius={8} style={{ marginBottom: 10 }} />
          <Skeleton height={40} width="80%" radius={8} style={{ alignSelf: 'flex-end', marginBottom: 10 }} />
          <Skeleton height={56} width="70%" radius={8} style={{ marginBottom: 10 }} />
          <Skeleton height={40} width="55%" radius={8} style={{ alignSelf: 'flex-end', marginBottom: 10 }} />
        </View>
      ) : (
        <FlatList
          ref={chatListRef}
          data={messages}
          keyExtractor={(item) => item.id}
          renderItem={renderMessage}
          style={staticStyles.chatList}
          contentContainerStyle={staticStyles.chatContentContainer}
          inverted
          // At the newest message a new one scrolls in; further up, the
          // messages being read stay where they are. Not while empty: iOS would
          // hold the place of the empty line, and the first message jumped.
          maintainVisibleContentPosition={
            messages.length ? { minIndexForVisible: 0, autoscrollToTopThreshold: 100 } : undefined
          }
          onScrollBeginDrag={() => {
            followingRef.current = false;
          }}
          // Inverted: the header is the end below the newest message.
          ListHeaderComponent={isMentorTyping ? <TypingIndicator color={accent} /> : null}
          ListEmptyComponent={
            messagesLoaded ? (
              <UIText variant="muted" style={staticStyles.emptyChat}>
                {`Say something to ${chatDetail?.name ?? "your mentor"}.`}
              </UIText>
            ) : null
          }
        />
      )}
      <View style={dynamicStyles.inputContainer}>
        {bannerMessage ? (
          <UIText
            variant="muted"
            color="textAccent"
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
            style={{ paddingHorizontal: 8, paddingBottom: 6 }}
          >
            {bannerMessage}
          </UIText>
        ) : null}
        <View style={staticStyles.inputRow}>
        <TextInput
          style={dynamicStyles.input}
          value={inputText}
          onChangeText={setInputText}
          placeholder={`message ${(chatDetail?.name ?? "your mentor").toLowerCase()}…`}
          placeholderTextColor={colors.textFaint}
          accessibilityLabel={`Message ${chatDetail?.name ?? "your mentor"}`}
          multiline={true}
          textAlignVertical="top"
          returnKeyType="default"
        />
        <TouchableOpacity
          style={[dynamicStyles.sendButton, !inputText.trim() && staticStyles.disabled]}
          onPress={handleSend}
          accessibilityLabel="Send message"
          accessibilityRole="button"
          disabled={!inputText.trim()}
        >
          <Ionicons
            name="send"
            size={18}
            // Marcus's accent is ink, off-white in dark: white would vanish.
            color={persona.slug === 'marcus' ? colors.textOnInk : colors.textWhite}
            style={{ marginLeft: 4 }}
          />
        </TouchableOpacity>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const staticStyles = StyleSheet.create({
  keyboardAvoiding: {
    flex: 1,
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  messageLeft: {
    alignSelf: "flex-start",
  },
  avatar: {
    width: width * 0.1,
    height: width * 0.1,
    borderRadius: width * 0.05,
    marginHorizontal: 8,
  },
  chatList: {
    flex: 1,
  },
  chatContentContainer: {
    paddingHorizontal: 8,
    paddingVertical: 10,
    flexGrow: 1,
  },
  emptyChat: {
    margin: "auto",
    textAlign: "center",
  },
  disabled: {
    opacity: 0.45,
  },
  messageContainer: {
    maxWidth: "80%",
    marginVertical: 4,
    margin: 10,
    padding: 8,
    paddingLeft: 12,
    paddingRight: 20,
    borderRadius: 8,
  },
  imageMessage: {
    width: 250,
    height: 250,
    borderRadius: 8,
  },
  mediaStyle: {
    marginVertical: 30,
    padding: 2,
    margin: 10,
    paddingLeft: 2,
    paddingRight: 2,
  },
  profileImageWrapper: {
    paddingHorizontal: 10,
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
  },
  goalsCardContainer: {
    maxWidth: "80%",
    marginVertical: 4,
    margin: 10,
    borderRadius: 8,
    overflow: "hidden",
  },
  goalsCardGradient: {
    padding: 12,
  },
});
