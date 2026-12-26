import React from "react";
import FontAwesome from "@expo/vector-icons/FontAwesome";
import { Tabs } from "expo-router";
import { Dimensions, Platform } from "react-native";

import { useColorScheme } from "@/components/useColorScheme";
import { useClientOnlyValue } from "@/components/useClientOnlyValue";
import { ROUTE_NAMES } from "@/constants/Routes";
import { Colors } from "@/constants";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTimezoneSync } from "@/hooks/useTimezoneSync";

// You can explore the built-in icon families and icons on the web at https://icons.expo.fyi/
function TabBarIcon(props: {
  name: React.ComponentProps<typeof FontAwesome>["name"];
  color: string;
}) {
  return <FontAwesome size={26} style={{ marginBottom: -3 }} {...props} />;
}

// React Navigation's own iOS label counts every route, and the hidden chat list
// made it "1 of 6". Android gets the tab role instead, so it keeps the default.
const TABS = ["today", "goals", "team", "feed", "me"];
const tabLabel = (title: string) =>
  Platform.OS === "ios" ? `${title}, tab, ${TABS.indexOf(title) + 1} of ${TABS.length}` : undefined;

const { height } = Dimensions.get("window");
export default function TabLayout() {
  useTimezoneSync();
  const colorScheme = useColorScheme();
  const insets = useSafeAreaInsets();
  const { tint } = Colors[colorScheme ?? "light"];
  return (
    <Tabs
      // Hi-Fi tab set (Q4): today · goals · team · feed · me.
      // Chat is intentionally NOT a top-level tab — conversation lives inside a
      // mentor (team → mentor) and inside failure/status flows.
      screenOptions={{
        tabBarActiveTintColor: tint,
        tabBarStyle: {
          backgroundColor: Colors[colorScheme ?? "light"].background,

          ...Platform.select({
            android: {
              paddingBottom: 10,
              height: insets.bottom + 70,
            },
            ios: {
              height: insets.bottom + 50,
            },
          }),
        },

        // Disable the static render of the header on web
        // to prevent a hydration error in React Navigation v6.
        headerShown: useClientOnlyValue(false, true),
      }}
    >
      <Tabs.Screen
        name={ROUTE_NAMES.TABS.HOME_SCREEN}
        options={{
          headerShown: false,
          title: "today",
          tabBarAccessibilityLabel: tabLabel("today"),
          tabBarIcon: ({ color }) => <TabBarIcon name="sun-o" color={color} />,
        }}
      />

      <Tabs.Screen
        name={ROUTE_NAMES.TABS.GOAL_LIST_SCREEN}
        options={{
          headerShown: false,
          title: "goals",
          tabBarAccessibilityLabel: tabLabel("goals"),
          tabBarIcon: ({ color }) => (
            <TabBarIcon name="bullseye" color={color} />
          ),
        }}
      />

      <Tabs.Screen
        name={ROUTE_NAMES.TABS.MENTORS_LIST_SCREEN}
        options={({ navigation }) => {
          // Messages are opened from team and have no tab of their own.
          const { routes, index } = navigation.getState();
          const isOnMessages = routes[index].name === ROUTE_NAMES.TABS.CHAT_LIST_SCREEN;
          return {
            headerShown: false,
            title: "team",
            // Lit for the eye below; in words here, as no tab counts as selected.
            tabBarAccessibilityLabel: isOnMessages
              ? `${tabLabel("team") ?? "team"}, selected`
              : tabLabel("team"),
            tabBarLabelStyle: isOnMessages && { color: tint },
            tabBarIcon: ({ color }) => (
              <TabBarIcon name="users" color={isOnMessages ? tint : color} />
            ),
          };
        }}
      />

      <Tabs.Screen
        name={ROUTE_NAMES.TABS.FEED_SCREEN}
        options={{
          headerShown: false,
          title: "feed",
          tabBarAccessibilityLabel: tabLabel("feed"),
          tabBarIcon: ({ color }) => (
            <TabBarIcon name="th-large" color={color} />
          ),
        }}
      />

      <Tabs.Screen
        name={ROUTE_NAMES.TABS.ME_SCREEN}
        options={{
          headerShown: false,
          title: "me",
          tabBarAccessibilityLabel: tabLabel("me"),
          tabBarIcon: ({ color }) => <TabBarIcon name="user" color={color} />,
        }}
      />

      {/* Chat list is no longer a top-level tab (Q4). Keep the route registered
          but off the bar so any lingering deep-link still resolves. */}
      <Tabs.Screen
        name={ROUTE_NAMES.TABS.CHAT_LIST_SCREEN}
        options={{ href: null, headerShown: false }}
      />
    </Tabs>
  );
}
