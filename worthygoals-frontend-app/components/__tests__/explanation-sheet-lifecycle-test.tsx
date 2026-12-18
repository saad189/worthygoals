/**
 * The seriousness check's three outs: Pause and Let it go act on the goal's
 * status (Oct 17 QA-29); "Push harder" raises its push level via the
 * explanation it records (PRD §9.4).
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import ExplanationSheet from '../ExplanationSheet';

const renderAtThirdMiss = () => {
  const onSubmit = jest.fn();
  const onGoalAction = jest.fn();
  const onClose = jest.fn();
  render(
    <ExplanationSheet
      personalityId="marcus"
      submitting={false}
      missCountThisWeek={2}
      onSubmit={onSubmit}
      onGoalAction={onGoalAction}
      onClose={onClose}
    />,
  );
  fireEvent.press(screen.getByText("Couldn't"));
  fireEvent.press(screen.getByText("That's the truth"));
  return { onSubmit, onGoalAction, onClose };
};

describe('ExplanationSheet seriousness check', () => {
  it.each([
    ['Pause this goal', 'pause'],
    ['Let it go', 'let_go'],
  ])('%s records the miss and acts on the goal', (label, action) => {
    const { onSubmit, onGoalAction, onClose } = renderAtThirdMiss();
    expect(screen.getByText('3RD MISS THIS WEEK')).toBeTruthy();

    fireEvent.press(screen.getByText(label));

    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ reason: 'couldnt' }));
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('pushHarder');
    expect(onGoalAction).toHaveBeenCalledWith(action);
    expect(onClose).toHaveBeenCalled();
  });

  it('"Push harder" asks for a harder push and keeps the sheet for the reaction', () => {
    const { onSubmit, onGoalAction, onClose } = renderAtThirdMiss();
    fireEvent.press(screen.getByText('I want it. Push harder.'));
    expect(onSubmit).toHaveBeenCalledWith({
      reason: 'couldnt',
      personalityId: 'marcus',
      pushHarder: true,
    });
    expect(onGoalAction).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
