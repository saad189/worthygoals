import React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { router, Stack } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';

import NotFound from '../+not-found';

it('leads from a dead link back to today, not to a second copy of it', async () => {
  const app = renderRouter(
    {
      _layout: () => <Stack />,
      '(tabs)/_layout': () => <Stack />,
      '(tabs)/home-screen': () => <Text>today</Text>,
      '+not-found': NotFound,
    },
    { initialUrl: '/home-screen' },
  );
  await act(async () => router.push('/no/such/place' as never));
  await act(async () =>
    void fireEvent.press(screen.getByRole('button', { name: 'Back to today' })),
  );
  expect(app.getPathname()).toBe('/home-screen');
  expect(app.getRouterState()!.routes[0].state!.routes).toHaveLength(1);
});
