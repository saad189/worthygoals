/** Where to get help, in the app's own voice: no mentor's avatar, name or type. */
import React from 'react';
import { Linking, StyleSheet, TouchableOpacity, View, ViewStyle } from 'react-native';
import { Text } from '@/components/ui';
import { useAppTheme } from '@/hooks/useAppTheme';

const CRISIS_RESOURCES =
  'Your wellbeing matters far more than any goal. ' +
  "You don't have to be okay, and you're not alone.\n\n" +
  "If you're in crisis:\n" +
  '• Call or text 988 (Suicide & Crisis Lifeline)\n' +
  '• Text HOME to 741741 (Crisis Text Line)\n' +
  '• International: findahelpline.com';

// ponytail: HOME is not filled in for them. Apple documents no message text in
// an sms: link, and a number the phone can't read would be worse than typing it.
const LINKS = [
  { label: 'Call 988', url: 'tel:988' },
  { label: 'Text HOME to 741741', url: 'sms:741741' },
  { label: 'Open findahelpline.com', url: 'https://findahelpline.com' },
];

/** Apple's smallest comfortable touch target. */
const TAP_HEIGHT = 44;

const openLink = async (url: string) => {
  try {
    await Linking.openURL(url);
  } catch {
    // No phone or no messages on this device: the text above still says it.
  }
};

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
      <View>
        {LINKS.map(({ label, url }) => (
          // TouchableOpacity, as in ui/Button: Pressable gets no touches in a sheet.
          <TouchableOpacity
            key={url}
            style={styles.link}
            onPress={() => openLink(url)}
            accessibilityRole="link"
            accessibilityLabel={digitByDigit(label)}
          >
            <Text style={styles.underlined}>{label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

/** The way to the resources from an answer; needs no network. */
export function NotOkayLink({ onPress }: { onPress: () => void }) {
  const { space } = useAppTheme();
  return (
    <TouchableOpacity
      style={[styles.link, { alignItems: 'center', marginTop: space['2'] }]}
      onPress={onPress}
      accessibilityLabel="I'm not okay — get support resources"
      accessibilityRole="button"
    >
      <Text variant="muted" style={styles.underlined}>
        I'm not okay
      </Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  link: { minHeight: TAP_HEIGHT, justifyContent: 'center' },
  underlined: { textDecorationLine: 'underline' },
});
