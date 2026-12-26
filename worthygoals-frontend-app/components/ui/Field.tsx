/**
 * Worthy Goals — Field (shell primitive)
 * ─────────────────────────────────────────────────────────────
 * The Hi-Fi form input: a mono uppercase label over a warm canvas input with
 * a hairline border — quiet chrome, ink text (§0). `secure` adds a mono
 * SHOW/HIDE toggle; an error swaps the border + message to the danger tone.
 * Replaces the legacy react-native-paper SubComponents TextInput +
 * PasswordField (rust-filled pills from the old design system).
 */
import React, { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  TextInputProps,
  View,
  ViewStyle,
} from 'react-native';
import { useAppTheme } from '@/hooks/useAppTheme';
import Text from './Text';
import TextInput from './TextInput';

type Props = Omit<TextInputProps, 'style'> & {
  label: string;
  errorText?: string;
  /** Helper line between the label and the box; it stays when there is an error. */
  description?: string;
  /** Password-style entry with a mono SHOW/HIDE toggle. */
  secure?: boolean;
  disabled?: boolean;
  style?: ViewStyle;
};

export default function Field({
  label,
  errorText,
  description,
  secure = false,
  disabled = false,
  style,
  ...rest
}: Props) {
  const { colors, fonts, fontSizes, space, radius } = useAppTheme();
  const [hidden, setHidden] = useState(true);

  return (
    <View style={[styles.container, { marginBottom: space['4'] }, style]}>
      <Text variant="eyebrow" style={{ marginBottom: space['2'] }}>
        {label}
      </Text>
      {/* Above the box: iOS scrolls only the box clear of the keyboard, and what
          is under it stays hidden while typing. Helper text stays visible
          alongside an error, at exactly the moment it is needed. */}
      {description ? (
        <Text variant="muted" style={{ marginBottom: space['2'] }}>
          {description}
        </Text>
      ) : null}
      {errorText ? (
        <Text
          variant="muted"
          color="dangerColor"
          style={{ marginBottom: space['2'] }}
          // Announced when it appears, without stealing focus (WCAG 4.1.3).
          accessibilityLiveRegion="polite"
          role="alert"
        >
          {errorText}
        </Text>
      ) : null}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          minHeight: 48,
          backgroundColor: colors.canvas,
          borderRadius: radius.md,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: errorText ? colors.dangerColor : colors.border,
          opacity: disabled ? 0.55 : 1,
        }}
      >
        <TextInput
          editable={!disabled}
          placeholderTextColor={colors.textFaint}
          secureTextEntry={secure && hidden}
          // The error must reach the input itself, not just sit near it: a
          // screen reader moving to this field otherwise announces the label
          // and nothing about why it was rejected (WCAG 3.3.1).
          accessibilityLabel={errorText ? `${label}. Error: ${errorText}` : label}
          accessibilityHint={description}
          aria-invalid={!!errorText}
          // A long text grows the page; scrolling inside, it kept every swipe.
          scrollEnabled={rest.multiline ? false : undefined}
          accessibilityState={{ disabled }}
          style={{
            flex: 1,
            color: colors.text,
            fontFamily: fonts.sans,
            fontSize: fontSizes.base,
            paddingVertical: space['3'],
            paddingHorizontal: space['4'],
          }}
          {...rest}
        />
        {secure ? (
          <Pressable
            onPress={() => setHidden((h) => !h)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={hidden ? 'Show password' : 'Hide password'}
            style={{ paddingHorizontal: space['4'] }}
          >
            <Text variant="eyebrow">{hidden ? 'show' : 'hide'}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { width: '100%' },
});
