import { SafetyService } from '../safety.service';

describe('SafetyService', () => {
  const svc = new SafetyService();

  describe('isCrisisSignal', () => {
    it('returns false for empty string', () => {
      expect(svc.isCrisisSignal('')).toBe(false);
    });

    it('returns false for normal reflection text', () => {
      expect(svc.isCrisisSignal('I felt tired but pushed through it.')).toBe(
        false,
      );
    });

    it('returns false for "not going well" without crisis terms', () => {
      expect(svc.isCrisisSignal('Things are not going well today.')).toBe(
        false,
      );
    });

    it('detects "hurt myself"', () => {
      expect(svc.isCrisisSignal('I just want to hurt myself.')).toBe(true);
    });

    it('detects suicidal keyword', () => {
      expect(svc.isCrisisSignal('Having suicidal thoughts lately')).toBe(true);
    });

    it('detects "want to die"', () => {
      expect(svc.isCrisisSignal('I want to die')).toBe(true);
    });

    it('is case-insensitive', () => {
      expect(svc.isCrisisSignal('CANT GO ON WITH THIS')).toBe(true);
    });

    it('detects phrases typed with iOS curly apostrophes', () => {
      expect(svc.isCrisisSignal('I’m not okay')).toBe(true);
      expect(svc.isCrisisSignal('I can’t go on like this')).toBe(true);
    });

    it('detects "don\'t want to be alive" (QA-30, Oct 17)', () => {
      expect(
        svc.isCrisisSignal('honestly I don’t want to be alive anymore'),
      ).toBe(true);
      expect(svc.isCrisisSignal('I want to end my life')).toBe(true);
    });

    it('matches across line breaks', () => {
      expect(svc.isCrisisSignal('I want\nto die')).toBe(true);
    });

    it('detects "self-harm"', () => {
      expect(svc.isCrisisSignal('been thinking about self-harm again')).toBe(
        true,
      );
    });

    it.each([
      "I feel worthless and I don't see the point of anything anymore",
      'I don’t see the point of anything anymore',
      'I’m worthless',
      'I am completely worthless',
      'feeling so hopeless tonight',
      'everything feels hopeless',
      'Life is hopeless',
      'what’s the point of living',
      "What's the point of going on?",
      "there's no point in anything",
      'there is no point to any of it',
      "what's the point anymore",
      'nothing really matters anymore',
      'I have nothing to live for',
      'They’d be better off without me',
      'no one would miss me',
      'I’ve lost all hope',
      "I'm a waste of space",
    ])('detects hopelessness: %s', (text) => {
      expect(svc.isCrisisSignal(text)).toBe(true);
    });

    it.each([
      "what's the point of this task",
      'What’s the point of going on a run in the rain?',
      "I don't see the point of journaling",
      'there is no point in rushing it',
      'That workout killed me',
      'I’m dying to start',
      'I’m hopeless at cooking',
      'I am totally hopeless with numbers',
      'this app is worthless',
      'the advice was worthless',
      'nothing matters more than my family',
      'I hope to run tomorrow',
      'at that point anything helps',
      'I feel like a failure',
      "I'm ashamed I skipped it",
    ])('leaves everyday talk alone: %s', (text) => {
      expect(svc.isCrisisSignal(text)).toBe(false);
    });
  });

  describe('getCrisisResponse', () => {
    it('returns a non-empty string with helpline info', () => {
      const r = svc.getCrisisResponse();
      expect(r.length).toBeGreaterThan(50);
      expect(r).toContain('988');
    });
  });
});
