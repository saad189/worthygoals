/**
 * Guards H2 (app side). Field rendered errorText as a plain sibling Text: no
 * live region, no invalid state, and no tie to the input — so the error was
 * announced to nobody and marked on nothing (WCAG 3.3.1 and 4.1.3 both
 * failed). Its ternary also swapped `description` out for `errorText`,
 * removing the helper text at exactly the moment it was needed.
 */
import React from 'react';
import { render, screen } from '@testing-library/react-native';

import Field from '../Field';

describe('Field accessibility', () => {
  it('marks the input invalid and names the error on it', () => {
    render(<Field label="Email" errorText="Enter a valid email" />);

    const input = screen.getByLabelText('Email. Error: Enter a valid email');
    expect(input.props['aria-invalid']).toBe(true);
  });

  it('is not marked invalid without an error', () => {
    render(<Field label="Email" />);

    const input = screen.getByLabelText('Email');
    expect(input.props['aria-invalid']).toBe(false);
  });

  it('spell-checks everything but an email address', () => {
    render(
      <>
        <Field label="Email" keyboardType="email-address" />
        <Field label="Name" />
      </>,
    );

    expect(screen.getByLabelText('Email').props.autoCorrect).toBe(false);
    expect(screen.getByLabelText('Name').props.autoCorrect).toBeUndefined();
  });

  it('announces the error without stealing focus', () => {
    render(<Field label="Email" errorText="Enter a valid email" />);

    const message = screen.getByText('Enter a valid email');
    expect(message.props.accessibilityLiveRegion).toBe('polite');
  });

  it('keeps the helper text visible alongside the error', () => {
    render(
      <Field
        label="Password"
        description="At least 8 characters"
        errorText="Too short"
      />,
    );

    // Both, not one replacing the other.
    expect(screen.getByText('At least 8 characters')).toBeTruthy();
    expect(screen.getByText('Too short')).toBeTruthy();
  });

  // Under the box they were behind the keyboard for as long as someone typed.
  it('says both above the box', () => {
    render(<Field label="Amount" description="No money moves" errorText="Too much" value="100" />);

    const page = JSON.stringify(screen.toJSON());
    const places = ['"Amount"', '"No money moves"]', '"Too much"', '"value":"100"'].map((s) =>
      page.indexOf(s),
    );
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });
});
