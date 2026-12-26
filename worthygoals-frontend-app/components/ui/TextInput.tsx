/**
 * Worthy Goals — TextInput (shell primitive)
 * ─────────────────────────────────────────────────────────────
 * React Native's TextInput with the growth limit ui/Text gives body copy.
 * Uncapped, the largest accessibility size put two words on a line. Screens
 * use this one, so every field shares the limit.
 * An email address is not checked for spelling: iOS underlined it in red.
 */
import React from 'react';
import { TextInput as RNTextInput } from 'react-native';
import { MAX_SCALE } from './Text';

export default function TextInput(props: React.ComponentPropsWithRef<typeof RNTextInput>) {
  return (
    <RNTextInput
      maxFontSizeMultiplier={MAX_SCALE.body}
      autoCorrect={props.keyboardType === 'email-address' ? false : undefined}
      {...props}
    />
  );
}
