/**
 * Worthy Goals — MentorAvatar (shell primitive)
 * ─────────────────────────────────────────────────────────────
 * Each personality is a distinct colour + shape (Hi-Fi §1):
 *   Marcus — ink, rounded square   Lyra — slate-blue circle   Goggs — rust square
 * Keyed by personalityId slug so it stays in sync with the backend runtime.
 * Presentational only — the letter mark; photo avatars layer in later.
 */
import React from 'react';
import { StyleSheet, View, ViewStyle } from 'react-native';
import { useAppTheme, AppTheme } from '@/hooks/useAppTheme';
import Text from './Text';

export type MentorId = 'marcus' | 'lyra' | 'goggs';

type Props = {
  /** personalityId slug; unknown ids fall back to a neutral ink square. */
  mentor?: string;
  size?: number;
  /** The mentor's name is written beside it: skip it, or the name is read twice. */
  decorative?: boolean;
  style?: ViewStyle;
};

function visual(mentor: string | undefined, colors: AppTheme['colors']) {
  switch (mentor) {
    case 'lyra':
      return { color: colors.mentorLyra, circle: true, letter: 'L', name: 'Lyra' };
    case 'goggs':
      return { color: colors.mentorGoggs, circle: false, letter: 'G', name: 'Goggs' };
    case 'marcus':
      return { color: colors.mentorMarcus, circle: false, letter: 'M', name: 'Marcus' };
    default:
      return {
        color: colors.mentorMarcus,
        circle: false,
        letter: (mentor?.[0] ?? '?').toUpperCase(),
        name: mentor ? mentor[0].toUpperCase() + mentor.slice(1) : 'Mentor',
      };
  }
}

export default function MentorAvatar({ mentor, size = 40, decorative = false, style }: Props) {
  const { colors, radius } = useAppTheme();
  const v = visual(mentor, colors);
  // The avatar is often the only marker of who is speaking (feed, chat list),
  // so it carries the mentor's name rather than reading as a bare letter.
  return (
    <View
      accessible={!decorative}
      accessibilityElementsHidden={decorative}
      importantForAccessibility={decorative ? 'no-hide-descendants' : 'auto'}
      accessibilityRole="image"
      accessibilityLabel={v.name}
      style={[
        styles.base,
        {
          width: size,
          height: size,
          borderRadius: v.circle ? size / 2 : radius.md,
          backgroundColor: v.color,
        },
        style,
      ]}
    >
      {/* Sized to the box, not the reader: scaling would clip the letter. */}
      <Text
        variant="title"
        // Marcus's colour is ink, which inverts in dark; Lyra's blue and
        // Goggs's rust carry white in both schemes.
        color={v.color === colors.mentorMarcus ? 'textOnInk' : 'white'}
        maxFontSizeMultiplier={1}
        style={{ fontSize: size * 0.42, lineHeight: size * 0.5 }}
      >
        {v.letter}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  base: { alignItems: 'center', justifyContent: 'center' },
});
