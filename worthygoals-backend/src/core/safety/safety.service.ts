import { Injectable } from '@nestjs/common';

@Injectable()
export class SafetyService {
  // Matched against normalize(text): lowercase, apostrophes dropped, whitespace
  // collapsed — so write keywords without apostrophes ("cant", not "can't").
  // ponytail: substring list, misses novel phrasings; an LLM classifier is the
  // upgrade path. A false positive shows resources, on a status for as long as
  // it is in the feed, and keeps a win off the board. Still err broad.
  private static readonly KEYWORDS = [
    'hurt myself',
    'harm myself',
    'kill myself',
    'want to die',
    'suicid',
    'self harm',
    'self-harm',
    'im not ok',
    'give up on life',
    'end it all',
    'cant go on',
    'no reason to live',
    'better off dead',
    'not worth living',
    'dont want to be alive',
    'dont want to live',
    'dont want to be here anymore',
    'want to be dead',
    'wish i was dead',
    'wish i were dead',
    'rather be dead',
    'end my life',
    'take my life',
    'no point in living',
    // Hopelessness and worthlessness.
    'better off without me',
    'be better without me',
    'nothing to live for',
    'nothing left to live for',
    'waste of space',
    'given up all hope',
    'no hope left',
    'no hope anymore',
    'no hope for me',
    'i dont matter',
    'i do not matter',
    'hate being alive',
    'dont want to exist',
    'wish i didnt exist',
    'wish i could disappear',
    'want to disappear',
    'never been born',
  ];

  // Hopelessness that a plain substring would confuse with everyday talk:
  // "what's the point of this task", "this app is worthless", "I'm hopeless at
  // cooking", "nothing matters more than family", "I finally see the point".
  private static readonly PATTERNS = [
    /\b(im|i am|am i|i felt|ive felt|feel|feeling)( (?!not\b)\w+){0,2} (worthless|hopeless)(?! (at|with|romantic)\b)/,
    /\b(im|i am) not worth (anything|it)\b/,
    /\b(im|i am|being|feel like)( (just|only|such|always|like|nothing but))* a burden\b/,
    /\b(no ?one|nobody) would( even)? (miss me|(care|notice) if i (died|disappeared|vanished|(was|were) (gone|dead)))\b/,
    /\b(everything|life|it all)( \w+)? (is|feels|felt|seems|looks)( \w+)? (hopeless|worthless|pointless|meaningless)\b/,
    /\b(lost|losing|given up|giving up) (all )?hope(?! (of|for|in|that)\b)/,
    /\b(have|theres|there is|see) no hope(?! (of|for|in|that)\b)/,
    /\b((?<!\b(i|now|finally) )see|see (no|any|a)|is|isnt|what|whats|there|theres|be|was) ((the|no|any) )?point (of|in|to) (anything|any of (it|this)|it all|everything|life(?! (insurance|coach))|living|being (alive|here)|going on(?= any ?more| like this|[^\w ]|\s*$))/,
    /\b(no|the|any) point any ?more\b/,
    /\bnothing( (?!else\b)\w+)? matters( to me)?(?= any ?more|[^\w ]|\s*$)/,
  ];

  // iOS smart punctuation types ’ (U+2019), not ', so "I’m not okay" from a
  // phone never matched "i'm not okay". Drop every apostrophe variant instead.
  private static normalize(text: string): string {
    return text
      .toLowerCase()
      .replace(/['‘’ʼ`´]/g, '')
      .replace(/\s+/g, ' ');
  }

  private static readonly CRISIS_RESPONSE =
    'It sounds like you might be having a really hard time right now. ' +
    'Your wellbeing matters far more than any goal. ' +
    "You don't have to be okay, and you don't have to go through this alone.\n\n" +
    "If you're in crisis, please reach out:\n" +
    '• Call or text 988 (Suicide & Crisis Lifeline)\n' +
    '• Text HOME to 741741 (Crisis Text Line)\n' +
    '• International: findahelpline.com';

  isCrisisSignal(text: string): boolean {
    if (!text) return false;
    const norm = SafetyService.normalize(text);
    return (
      SafetyService.KEYWORDS.some((kw) => norm.includes(kw)) ||
      SafetyService.PATTERNS.some((re) => re.test(norm))
    );
  }

  getCrisisResponse(): string {
    return SafetyService.CRISIS_RESPONSE;
  }
}
