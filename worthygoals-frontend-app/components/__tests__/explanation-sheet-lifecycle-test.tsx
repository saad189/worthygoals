/**
 * The seriousness check (screen 11). It follows the answer: the server reads the
 * words first, so a note about self-harm gets the resources and not "Do you
 * actually want this?", and leaving at the check loses nothing. Its three outs
 * act on the goal: Push harder raises its push level (PRD §9.4), Pause and Let
 * it go change its status (Oct 17 QA-29).
 */
import React from 'react';
import { configure, fireEvent, render, screen } from '@testing-library/react-native';

import ExplanationSheet from '../ExplanationSheet';

// Drawn without being opened: a closed sheet is hidden from VoiceOver.
configure({ defaultIncludeHiddenElements: true });

// The real sheet's animations outlive a test and could bring the whole run down.
jest.mock('@gorhom/bottom-sheet', () => {
  const Open = ({ children }: { children: unknown }) => children;
  return {
    __esModule: true,
    default: Open,
    BottomSheetScrollView: Open,
    BottomSheetTextInput: require('react-native').TextInput,
  };
});

type Props = React.ComponentProps<typeof ExplanationSheet>;
const REACTION = 'Tomorrow, then.';
const CHECK = 'Do you actually want this?';

const answer = (reason: string, misses: number) => {
  const onSubmit = jest.fn();
  const onGoalAction = jest.fn();
  const onClose = jest.fn();
  const sheet = (more: Partial<Props> = {}) => (
    <ExplanationSheet
      personalityId="marcus"
      submitting={false}
      missCountThisWeek={misses}
      onSubmit={onSubmit}
      onGoalAction={onGoalAction}
      onClose={onClose}
      {...more}
    />
  );
  const { rerender } = render(sheet());
  fireEvent.press(screen.getByText(reason));
  fireEvent.press(screen.getByText("That's the truth"));
  return { onSubmit, onGoalAction, onClose, update: (more: Partial<Props>) => rerender(sheet(more)) };
};

describe('ExplanationSheet seriousness check', () => {
  it.each([
    ['Chose not to', 0, 'chose_not_to', 'A deliberate skip'],
    ["Couldn't", 2, 'couldnt', '3RD MISS THIS WEEK'],
  ])('"%s" after %i misses is sent first, then asked about', (label, misses, reason, title) => {
    const { onSubmit, update } = answer(label, misses);
    expect(onSubmit).toHaveBeenCalledWith({ reason, personalityId: 'marcus' }, true);
    expect(screen.queryByText(CHECK)).toBeNull();
    update({ submitting: true });
    expect(screen.queryByText(CHECK)).toBeNull();

    // The refetched week has this miss in it by now, and there may be no reaction.
    update({ recorded: true, missCountThisWeek: misses + 1 });
    expect(screen.getByText(CHECK)).toBeTruthy();
    expect(screen.getByText(title)).toBeTruthy();
    update({ recorded: true, missCountThisWeek: misses + 1, mentorReaction: REACTION });
    expect(screen.getByText(CHECK)).toBeTruthy();
    expect(screen.queryByText(REACTION)).toBeNull();
  });

  it('gives a crisis the resources and nothing else', () => {
    const { update } = answer('Chose not to', 2);
    update({ recorded: true, safetyFlag: true, mentorReaction: 'Call or text 988' });
    expect(screen.getByText('Resources')).toBeTruthy();
    expect(screen.queryByText(CHECK)).toBeNull();
  });

  it('goes straight to the reaction on any other miss', () => {
    const { onSubmit, update } = answer('Forgot', 1);
    expect(onSubmit).toHaveBeenCalledWith(expect.anything(), false);
    // The second of the week, counted again by the refetch.
    update({ recorded: true, missCountThisWeek: 2, mentorReaction: REACTION });
    expect(screen.getByText(REACTION)).toBeTruthy();
    expect(screen.queryByText(CHECK)).toBeNull();
  });

  it.each([
    ['Pause this goal', 'pause'],
    ['Let it go', 'let_go'],
  ])('%s acts on the goal and closes', (label, action) => {
    const { onSubmit, onGoalAction, onClose, update } = answer("Couldn't", 2);
    update({ recorded: true, mentorReaction: REACTION });
    fireEvent.press(screen.getByText(label));
    expect(onGoalAction).toHaveBeenCalledWith(action);
    expect(onClose).toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it.each([
    [REACTION, 0],
    [undefined, 1],
  ])('"Push harder" raises the goal and goes on to the reaction (%s)', (mentorReaction, closes) => {
    const { onSubmit, onGoalAction, onClose, update } = answer("Couldn't", 2);
    update({ recorded: true, mentorReaction });
    fireEvent.press(screen.getByText('I want it. Push harder.'));
    expect(onGoalAction).toHaveBeenCalledWith('push');
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(closes);
    if (mentorReaction) expect(screen.getByText(mentorReaction)).toBeTruthy();
  });
});
