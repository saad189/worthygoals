/**
 * Goal creation ① · THE ASK (Hi-Fi flow ② · screen 04, step 1/3).
 * "Convert a 6-field form into 1 field of capture." One free-text field — say
 * it like you'd say it to a friend; the AI shapes it on the next screen. To
 * dictate, there is the keyboard's own microphone. Reskinned onto the
 * warm-paper ui/ primitives (U5).
 */
import React, { useEffect, useState } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { StackNavigationProp } from '@react-navigation/stack';
import { ParamListBase } from '@react-navigation/native';
import { uuid } from 'expo-modules-core';

import { Button, Header, Screen, StepDots, Text, TextInput } from '@/components/ui';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useToast } from '@/hooks/useToastNotification';
import { ROUTE_NAMES } from '@/constants/Routes';
import { track } from '@/services/observability';

const RAW_MAX = 1000; // ProposeGoalDto.raw
const FULL = "That's all that fits. The short version is enough.";

export default function GoalCreateScreen() {
  const { colors, space, radius, fonts, fontSizes } = useAppTheme();
  const navigation = useNavigation<StackNavigationProp<ParamListBase>>();
  const { showInfoMessage } = useToast();
  const [raw, setRaw] = useState('');
  // One goal for each time the wizard is opened. This page stays under the next
  // two, so going back and signing again replaces what a failed try had saved.
  const [goalId] = useState(() => uuid.v4());
  const { mentor, onboarding } = useLocalSearchParams<{ mentor?: string; onboarding?: string }>();
  useEffect(
    () => track('goal_wizard_started', { from_mentor: !!mentor, onboarding: onboarding === 'true' }),
    [],
  );

  const canProceed = raw.trim().length >= 5;

  const goPropose = (skip?: boolean) =>
    navigation.navigate(ROUTE_NAMES.GOAL.GOAL_PROPOSE_SCREEN, {
      raw: raw.trim(),
      goalId,
      ...(skip ? { skip: 'true' } : {}),
      ...(mentor ? { mentor } : {}),
      ...(onboarding ? { onboarding } : {}),
    } as never);

  return (
    <Screen scroll avoidKeyboard>
      <View style={styles.stepRow}>
        <StepDots total={3} active={0} />
        <Text variant="mono">1 / 3</Text>
      </View>

      {/* Onboarding offered "Later" on the screen before this one. */}
      <Header
        title="What do you want to do?"
        onBack={onboarding === 'true' ? undefined : () => router.back()}
      />
      <Text variant="muted" style={{ marginBottom: space['6'] }}>
        Say it like you'd say it to a friend. We'll shape it after.
      </Text>

      <TextInput
        value={raw}
        onChangeText={(v) => {
          setRaw(v);
          if (v.length < RAW_MAX || raw.length >= RAW_MAX) return;
          // The line below the field is under the keyboard by now.
          showInfoMessage(FULL);
          // The message is a live region, which is Android's alone.
          if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(FULL);
        }}
        maxLength={RAW_MAX}
        multiline
        scrollEnabled={false} // a long text grows the page, which scrolls
        autoFocus
        placeholder="run a 5k three times a week before the wedding in june"
        placeholderTextColor={colors.textMuted}
        accessibilityLabel="Describe your goal"
        style={{
          fontFamily: fonts.sans,
          fontSize: fontSizes.lg,
          lineHeight: fontSizes.lg * 1.45,
          fontStyle: 'italic',
          color: colors.text,
          backgroundColor: colors.canvas,
          borderRadius: radius.lg,
          borderWidth: 1,
          borderStyle: 'dashed',
          borderColor: colors.textMuted,
          padding: space['4'],
          minHeight: 120,
          textAlignVertical: 'top',
        }}
      />
      {raw.length >= RAW_MAX ? (
        <Text variant="muted" style={{ marginTop: space['2'] }}>
          {FULL}
        </Text>
      ) : null}

      <View style={{ marginTop: space['5'], gap: space['2'] }}>
        <Button label="Next →" onPress={() => goPropose()} disabled={!canProceed} />
        {/* Never disabled: "fill it in myself" is the way past the AI step,
            so gating it on the AI step's own input made it look dead. */}
        <Button
          label="Skip — fill it in myself"
          variant="link"
          onPress={() => goPropose(true)}
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 18,
  },
});
