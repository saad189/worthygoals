/**
 * Worthy Goals — Header (shell primitive)
 * ─────────────────────────────────────────────────────────────
 * The editorial screen headline: a mono eyebrow over a big Newsreader-italic
 * display line — the recurring header on nearly every Hi-Fi screen (§0).
 */
import React from 'react';
import { Pressable, View, ViewStyle } from 'react-native';
import { useAppTheme } from '@/hooks/useAppTheme';
import Text from './Text';

type Props = {
  title: string;
  /** Small uppercase mono label above the title (e.g. "WORTHY GOALS · V1"). */
  eyebrow?: string;
  align?: 'left' | 'center';
  /** Show a back affordance above the title; usually `() => router.back()`. */
  onBack?: () => void;
  /** Keep the back affordance in place but dead, while the screen is working. */
  backDisabled?: boolean;
  /** Trailing controls (profile avatar, action button…) on the title row. */
  right?: React.ReactNode;
  style?: ViewStyle;
};

export default function Header({ title, eyebrow, align = 'left', onBack, backDisabled, right, style }: Props) {
  const { space, colors } = useAppTheme();
  return (
    <View style={[{ marginBottom: space['5'] }, style]}>
      {onBack ? (
        <Pressable
          onPress={onBack}
          disabled={backDisabled}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          hitSlop={12}
          style={({ pressed }) => [
            // The eyebrow normally keeps it off the title.
            { marginBottom: space[eyebrow ? '2' : '6'] },
            pressed && { opacity: 0.6 },
            backDisabled && { opacity: 0.45 },
          ]}
        >
          <Text variant="eyebrow" style={{ color: colors.text }}>
            ‹ BACK
          </Text>
        </Pressable>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end' }}>
        {/* flex:1 keeps center-aligned titles centred and left titles flush-left;
            textAlign places them. The lines stay full width: iOS clips text to
            its box, and one hugging the title cut the lean off its last italic
            letter ("board"). */}
        <View style={{ flex: 1 }}>
          {eyebrow ? (
            <Text variant="eyebrow" style={{ marginBottom: space['2'], textAlign: align }}>
              {eyebrow}
            </Text>
          ) : null}
          <Text variant="display" style={{ textAlign: align }}>
            {title}
          </Text>
        </View>
        {right ? <View style={{ marginLeft: space['4'] }}>{right}</View> : null}
      </View>
    </View>
  );
}
