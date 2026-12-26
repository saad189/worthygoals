/**
 * How often a task comes back: once, daily or weekly. Shared by "Add a task"
 * and by the goal wizard when there is no AI draft to say it.
 */
import React from 'react';
import { View } from 'react-native';

import { Card, Text } from '@/components/ui';
import { useAppTheme } from '@/hooks/useAppTheme';

export type Repeat = 'none' | 'daily' | 'weekly';

const OPTIONS: ReadonlyArray<{ value: Repeat; label: string }> = [
  { value: 'none', label: 'Once' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
];

export default function RepeatField({
  value,
  onChange,
}: {
  value: Repeat;
  onChange: (r: Repeat) => void;
}) {
  const { space } = useAppTheme();
  return (
    <View style={{ gap: space['2'] }}>
      <Text variant="eyebrow" color="textMuted">
        HOW OFTEN
      </Text>
      {/* Same row as the wizard's categories: it wraps before a word splits. */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space['2'] }}>
        {OPTIONS.map((o) => (
          <Card
            key={o.value}
            selected={o.value === value}
            onPress={() => onChange(o.value)}
            accessibilityLabel={o.label}
            style={{ flexGrow: 1, minWidth: '30%', alignItems: 'center', padding: space['3'] }}
          >
            <Text variant="label">{o.label}</Text>
          </Card>
        ))}
      </View>
      <Text variant="muted">Starts today.</Text>
    </View>
  );
}
