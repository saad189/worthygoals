/** The evening hours to pick from, on the me tab and the first goal. */
import React from 'react';
import { View } from 'react-native';
import { Card, Text } from '@/components/ui';
import { useAppTheme } from '@/hooks/useAppTheme';
import { formatHour } from '@/helpers';

// The server's CHECK_IN_HOURS: anything outside it is a 400.
const HOURS = [17, 18, 19, 20, 21, 22];

export default function CheckInHours({
  hour,
  onPick,
}: {
  hour: number;
  onPick: (hour: number) => void;
}) {
  const { space } = useAppTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space['2'] }}>
      {HOURS.map((h) => (
        <Card
          key={h}
          selected={h === hour}
          onPress={() => onPick(h)}
          accessibilityLabel={formatHour(h)}
          style={{ flexGrow: 1, minWidth: '30%', alignItems: 'center', padding: space['3'] }}
        >
          <Text variant="label">{formatHour(h)}</Text>
        </Card>
      ))}
    </View>
  );
}
