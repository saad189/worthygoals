/**
 * Goal creation ① · THE ASK (Hi-Fi flow ② · screen 04, step 1/3).
 * "Convert a 6-field form into 1 field of capture." One voice-first free-text
 * field — say it like you'd say it to a friend; the AI shapes it on the next
 * screen. Reskinned onto the warm-paper ui/ primitives (U5).
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  TextInput as RNTextInput,
  View,
} from 'react-native';
import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { StackNavigationProp } from '@react-navigation/stack';
import { ParamListBase } from '@react-navigation/native';
import Svg, { Path } from 'react-native-svg';

import { Button, Header, Screen, StepDots, Text, TextInput } from '@/components/ui';
import { useAppTheme } from '@/hooks/useAppTheme';
import { ROUTE_NAMES } from '@/constants/Routes';
import { track } from '@/services/observability';

export default function GoalCreateScreen() {
  const { colors, space, radius, fonts, fontSizes } = useAppTheme();
  const navigation = useNavigation<StackNavigationProp<ParamListBase>>();
  const inputRef = useRef<RNTextInput>(null);
  const [raw, setRaw] = useState('');
  const { mentor, onboarding } = useLocalSearchParams<{ mentor?: string; onboarding?: string }>();
  useEffect(
    () => track('goal_wizard_started', { from_mentor: !!mentor, onboarding: onboarding === 'true' }),
    [],
  );

  const canProceed = raw.trim().length >= 5;

  const goPropose = (skip?: boolean) =>
    navigation.navigate(ROUTE_NAMES.GOAL.GOAL_PROPOSE_SCREEN, {
      raw: raw.trim(),
      ...(skip ? { skip: 'true' } : {}),
      ...(mentor ? { mentor } : {}),
      ...(onboarding ? { onboarding } : {}),
    } as never);

  return (
    <Screen scroll>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.flex}
      >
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
          ref={inputRef}
          value={raw}
          onChangeText={setRaw}
          maxLength={1000} // ProposeGoalDto.raw
          multiline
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
            minHeight: 150,
            textAlignVertical: 'top',
          }}
        />

        <View style={{ marginTop: space['8'], gap: space['2'] }}>
          <View style={styles.ctaRow}>
            <Button
              label="Hold to talk"
              variant="secondary"
              onPress={() => inputRef.current?.focus()}
              icon={
                <Svg width={14} height={14} viewBox="0 0 14 14">
                  <Path
                    d="M7 1.5v8 M3.5 5v3a3.5 3.5 0 007 0V5 M2 12.5h10"
                    stroke={colors.text}
                    strokeWidth={1.4}
                    fill="none"
                    strokeLinecap="round"
                  />
                </Svg>
              }
              style={{ flex: 1 }}
            />
            <Button label="Next →" onPress={() => goPropose()} disabled={!canProceed} style={{ flex: 1 }} />
          </View>
          {/* Never disabled: "fill it in myself" is the way past the AI step,
              so gating it on the AI step's own input made it look dead. */}
          <Button
            label="Skip — fill it in myself"
            variant="link"
            onPress={() => goPropose(true)}
          />
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 18,
  },
  ctaRow: { flexDirection: 'row', gap: 10 },
});
