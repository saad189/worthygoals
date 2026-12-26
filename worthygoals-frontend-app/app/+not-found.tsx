import React from 'react';
import { router, Stack } from 'expo-router';

import { Button, Header, Screen, Text } from '@/components/ui';
import { ROUTE_NAMES } from '@/constants/Routes';

/** Only signed-in users see this: the guard in _layout sends everyone else to auth. */
export default function NotFoundScreen() {
  return (
    <Screen center>
      <Stack.Screen options={{ headerShown: false }} />
      {/* Header has no width of its own: centred here, it measures 0 wide. */}
      <Header
        align="center"
        eyebrow="WRONG TURN"
        title="Nothing here."
        style={{ alignSelf: 'stretch' }}
      />
      <Text variant="muted" style={{ textAlign: 'center' }}>
        That link doesn't lead anywhere in the app.
      </Text>
      <Button
        label="Back to today"
        variant="link"
        onPress={() =>
          router.dismissTo(`/${ROUTE_NAMES.TABS.self}/${ROUTE_NAMES.TABS.HOME_SCREEN}` as never)
        }
      />
    </Screen>
  );
}
