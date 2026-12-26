/** Where to get help, in the app's own voice: no mentor's avatar, name or type. */
import React from 'react';
import { View, ViewStyle } from 'react-native';
import { Text } from '@/components/ui';
import { useAppTheme } from '@/hooks/useAppTheme';

const CRISIS_RESOURCES =
  'Your wellbeing matters far more than any goal. ' +
  "You don't have to be okay, and you're not alone.\n\n" +
  "If you're in crisis:\n" +
  '• Call or text 988 (Suicide & Crisis Lifeline)\n' +
  '• Text HOME to 741741 (Crisis Text Line)\n' +
  '• International: findahelpline.com';

/** "9 8 8": a screen reader says 988 as nine hundred and eighty-eight. */
const digitByDigit = (text: string) => text.replace(/\d(?=\d)/g, '$& ');

interface Props {
  /** The server's words, when it sent some. */
  text?: string;
  style?: ViewStyle;
}

export default function CrisisResources({ text = CRISIS_RESOURCES, style }: Props) {
  const { space } = useAppTheme();
  return (
    <View style={[{ gap: space['3'] }, style]}>
      <Text variant="eyebrow">Resources</Text>
      <Text accessibilityLabel={digitByDigit(text)}>{text}</Text>
    </View>
  );
}
