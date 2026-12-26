/**
 * "Did you do it?" — Hi-Fi flow ④, screen 08 (the recommended artboard).
 * The full-screen binary moment that intercepts a pending task tap before the
 * success / failure sheets open: one loud question, the mentor waiting, two
 * answers. "Single binary, loud. The kicker names the moment so the answer
 * feels weighed."
 */
import React, { useRef } from 'react';
import { Modal, StyleSheet, Pressable, View } from 'react-native';
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context';

import { Button, MentorAvatar, Screen, Text } from '@/components/ui';
import { personaBySlug } from '@/constants/Personalities';
import { pastDayLabel } from '@/helpers/DateUtil';
import { useAppTheme } from '@/hooks/useAppTheme';

type Props = {
  visible: boolean;
  taskTitle?: string;
  /** The day the task belongs to ("YYYY-MM-DD"), named when it is over. */
  taskDay?: string | null;
  /** Personality slug of the goal's mentor; unknown → "your mentor". */
  personalityId?: string | null;
  /** "Yes" — hands off to the success path (screen 09). */
  onYes: () => void;
  /** "Not today" — hands off to the failure path (screen 10). */
  onNotToday: () => void;
  /** Quiet escape for a mis-tap; the sheets stay unopened. */
  onDismiss: () => void;
};

export default function DidYouDoIt({
  visible,
  taskTitle,
  taskDay,
  personalityId,
  onYes,
  onNotToday,
  onDismiss,
}: Props) {
  const { space } = useAppTheme();
  const persona = personaBySlug(personalityId ?? undefined);
  // The task is let go of before the page has faded out: keep its words till then.
  const asked = useRef({ taskTitle, taskDay });
  if (visible) asked.current = { taskTitle, taskDay };
  const pastDay = pastDayLabel(asked.current.taskDay);

  return (
    <Modal
      visible={visible}
      animationType="fade"
      onRequestClose={onDismiss}
      statusBarTranslucent
    >
      {/* A Modal is its own native root: the app's SafeAreaProvider doesn't
          reach it, so Screen got zero insets and "not now" drew under the iOS
          status bar, where taps never land — the only ways out were the answers.
          Its first sizes are given, or Yes is laid out lower and then moves up. */}
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <Screen>
          <View style={styles.cancelRow}>
            <Pressable
              onPress={onDismiss}
              accessibilityRole="button"
              accessibilityLabel="Not now"
              hitSlop={12}
            >
              <Text variant="muted">not now</Text>
            </Pressable>
          </View>

          <View style={styles.center}>
            <Text variant="eyebrow" style={{ marginBottom: space['4'], textAlign: 'center' }}>
              {[asked.current.taskTitle ?? 'your task', pastDay].filter(Boolean).join(' · ')}
            </Text>
            <Text variant="display" style={styles.question}>
              Did you do it?
            </Text>

            <View style={[styles.kickerRow, { marginTop: space['6'], gap: space['3'] }]}>
              <MentorAvatar mentor={persona?.slug} size={28} decorative />
              <Text variant="muted" style={styles.kicker}>
                {`${persona?.name.toLowerCase() ?? 'your mentor'} is waiting for the answer.`}
              </Text>
            </View>
          </View>

          <View style={{ paddingBottom: space['4'], gap: space['3'] }}>
            <Button label="Yes" onPress={onYes} />
            <Button label={pastDay ? 'No' : 'Not today'} variant="secondary" onPress={onNotToday} />
          </View>
        </Screen>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  cancelRow: { alignItems: 'flex-end' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  question: { textAlign: 'center' },
  kickerRow: { flexDirection: 'row', alignItems: 'center' },
  kicker: { flexShrink: 1 },
});
