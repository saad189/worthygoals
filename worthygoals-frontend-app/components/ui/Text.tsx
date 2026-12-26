/**
 * Worthy Goals — Text (typography primitive)
 * ─────────────────────────────────────────────────────────────
 * The single font router. Every brand text style flows through a `variant`
 * here, so no screen hardcodes a font family, size, or weight (E-4 / §F).
 *
 * Type roles (Hi-Fi §0):
 *   display      — Newsreader italic, the editorial product voice
 *   title        — Geist semibold, section headings
 *   body / muted — Geist, primary / secondary copy
 *   label        — Geist medium, button + field labels
 *   eyebrow      — JetBrains Mono, uppercase letter-spaced metadata
 *   mono         — JetBrains Mono, inline structured data
 */
import React from 'react';
import { Text as RNText, TextProps as RNTextProps, TextStyle } from 'react-native';
import { useAppTheme, AppTheme } from '@/hooks/useAppTheme';

export type TextVariant =
  | 'display'
  | 'title'
  | 'body'
  | 'muted'
  | 'label'
  | 'eyebrow'
  | 'mono';

type ColorKey = keyof AppTheme['colors'];

export type AppTextProps = RNTextProps & {
  variant?: TextVariant;
  /** Semantic colour token; overrides the variant default. */
  color?: ColorKey;
};

function variantStyle(variant: TextVariant, t: AppTheme): { style: TextStyle; color: ColorKey } {
  const { fonts, fontSizes, fontWeights, space } = t;
  switch (variant) {
    case 'display':
      return {
        color: 'text',
        style: {
          fontFamily: fonts.serifItalic,
          fontSize: fontSizes['3xl'],
          lineHeight: fontSizes['3xl'] * 1.1,
          // iOS clips text to its box, and this italic leans out of it: up to
          // 0.19em, 9.4pt at the largest text size. Room on both sides, taken
          // back by the margins so the text doesn't move.
          paddingHorizontal: space['3'],
          marginHorizontal: -space['3'],
        },
      };
    case 'title':
      return {
        color: 'text',
        style: { fontFamily: fonts.sans, fontSize: fontSizes.lg, fontWeight: fontWeights.semibold },
      };
    case 'body':
      return {
        color: 'text',
        style: { fontFamily: fonts.sans, fontSize: fontSizes.base, lineHeight: fontSizes.base * 1.5 },
      };
    case 'muted':
      return {
        color: 'textMuted',
        style: { fontFamily: fonts.sans, fontSize: fontSizes.sm, lineHeight: fontSizes.sm * 1.5 },
      };
    case 'label':
      return {
        color: 'text',
        style: { fontFamily: fonts.sans, fontSize: fontSizes.base, fontWeight: fontWeights.medium },
      };
    case 'eyebrow':
      return {
        color: 'textMuted',
        style: {
          fontFamily: fonts.mono,
          fontSize: fontSizes['2xs'],
          letterSpacing: 1.5,
          textTransform: 'uppercase',
        },
      };
    case 'mono':
      return {
        color: 'textMuted',
        style: { fontFamily: fonts.mono, fontSize: fontSizes.xs },
      };
  }
}

/**
 * How far each role may grow with the system text size. Uncapped, the largest
 * accessibility size broke "today" mid-word and clipped avatar initials (QA-43,
 * Oct 17). Reading copy keeps most of the scale; display headlines, already
 * 30pt+, keep the least. Callers can still pass maxFontSizeMultiplier.
 */
export const MAX_SCALE: Record<TextVariant, number> = {
  display: 1.3,
  title: 1.5,
  body: 2,
  muted: 2,
  label: 1.6,
  eyebrow: 1.5,
  mono: 1.5,
};

/**
 * `primary` and `tint` are the brand rust, which is a fill colour — white on it
 * is 5.22:1. As *text* it only reaches 4.30:1 on canvas and 3.42:1 in dark
 * mode. Callers write `color="primary"` meaning "the accent one", so the
 * substitution happens here rather than at ~17 call sites, and the fills that
 * genuinely use colors.primary are untouched. `dangerColor` is the same rust.
 */
const TEXT_SAFE: Partial<Record<ColorKey, ColorKey>> = {
  primary: 'textAccent',
  tint: 'textAccent',
  dangerColor: 'textAccent',
};

export default function Text({ variant = 'body', color, style, ...rest }: AppTextProps) {
  const theme = useAppTheme();
  const v = variantStyle(variant, theme);
  const requested = color ?? v.color;
  const resolved = theme.colors[TEXT_SAFE[requested] ?? requested] as string;
  return (
    <RNText
      maxFontSizeMultiplier={MAX_SCALE[variant]}
      style={[v.style, { color: resolved }, style]}
      {...rest}
    />
  );
}
