/**
 * Worthy Goals — Icon (shell primitive)
 * ─────────────────────────────────────────────────────────────
 * A glyph from the icon font the tab bar already loads. Use this, not an emoji
 * or a symbol: the brand fonts have neither, and what the system draws instead
 * was a boxed "?" on the iOS 26.3 simulator, in ui/Text and in React Native's
 * own Text alike.
 *
 * Always hidden from screen readers: the control or text beside it says it.
 */
import React from 'react';
import FontAwesome from '@expo/vector-icons/FontAwesome';
import { useAppTheme, AppTheme } from '@/hooks/useAppTheme';

type Props = {
  name: React.ComponentProps<typeof FontAwesome>['name'];
  size: number;
  /** Semantic colour token. */
  color?: keyof AppTheme['colors'];
};

export default function Icon({ name, size, color = 'text' }: Props) {
  const { colors } = useAppTheme();
  return (
    <FontAwesome
      name={name}
      size={size}
      color={colors[color] as string}
      accessible={false}
      importantForAccessibility="no"
    />
  );
}
