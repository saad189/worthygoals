import {
  ChangeDetectionStrategy, Component, ElementRef, Injector, OnInit,
  afterNextRender, computed, inject, signal, viewChild,
} from '@angular/core';
import { PageShell } from '../../components/page-shell/page-shell';
import { EmailCapture } from '../../components/email-capture/email-capture';
import { SeoService } from '../../shared/seo.service';
import { BRAND, CTA, QUIZ } from '../../data/content';
import { PERSONALITIES, Personality, TONE_TEST_CARDS, recommendPersonality } from '../../data/mentor-match';

/**
 * Public "which mentor matches you" quiz: the app's forced-choice tone test,
 * one card at a time, then the matched mentor and the waitlist form.
 * Answers live in signals only — no storage, no network, no analytics.
 *
 * Focus: the two choice buttons stay in the DOM between cards (only their
 * text changes), so keyboard focus is never dropped; the counter is a polite
 * live region. When the result replaces the deck, focus moves to its heading.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'wg-quiz',
  standalone: true,
  imports: [PageShell, EmailCapture],
  template: `
    <wg-page-shell [eyebrow]="copy.eyebrow" [heading]="copy.heading">
      @if (match(); as m) {
        <section class="result" aria-labelledby="quiz-result-h">
          <p class="eyebrow">{{ copy.resultEyebrow }}</p>
          <div class="who">
            <span [class]="'crest ' + m.shape" [style.background]="m.color" aria-hidden="true">{{ m.name[0] }}</span>
            <h2 id="quiz-result-h" tabindex="-1" #resultHeading>{{ m.name }} <span class="role">· {{ m.role }}</span></h2>
          </div>
          <blockquote class="sample">“{{ m.sampleLine }}”</blockquote>

          <h3 class="team-h">{{ copy.teamLabel }}</h3>
          <ul class="team">
            @for (p of others(); track p.slug) {
              <li>
                <span [class]="'crest small ' + p.shape" [style.background]="p.color" aria-hidden="true">{{ p.name[0] }}</span>
                <!-- Space inside the span: Angular drops the whitespace-only node between </b> and <span>. -->
                <span><b>{{ p.name }}</b><span class="role"> · {{ p.role }}</span><br>“{{ p.sampleLine }}”</span>
              </li>
            }
          </ul>

          <p class="join-lead">{{ copy.joinLead }}</p>
          <wg-email-capture inputId="email-quiz" [buttonLabel]="cta.buttonLabel" />
          <button type="button" class="btn btn-ghost restart" (click)="restart()">{{ copy.restartLabel }}</button>
        </section>
      } @else {
        <div class="deck">
          <p class="counter" aria-live="polite">Question {{ index() + 1 }} of {{ total }}</p>
          <h2 class="question" tabindex="-1" #question>{{ copy.question }}</h2>
          <div class="choices">
            <button type="button" class="choice soft" (click)="choose(false)">
              <span class="tag">{{ copy.softLabel }}</span>
              <span class="line">“{{ card().soft }}”</span>
              <span class="caption">{{ copy.softCaption }}</span>
            </button>
            <span class="or" aria-hidden="true">or</span>
            <button type="button" class="choice hard" (click)="choose(true)">
              <span class="tag">{{ copy.hardLabel }}</span>
              <span class="line">{{ card().hard }}</span>
              <span class="caption">{{ copy.hardCaption }}</span>
            </button>
          </div>
          <button type="button" class="skip" (click)="finish(hardCount(), index())">{{ copy.skipLabel }}</button>
        </div>
      }
      <p class="note">{{ copy.privacyNote }}</p>
    </wg-page-shell>
  `,
  styles: [`
    [tabindex="-1"]:focus { outline: none; }
    h2 { font-size: clamp(24px, 3.4vw, 32px); color: var(--ink); }
    .counter, .tag, .team-h, .note { font-family: var(--mono); font-size: 12.5px; letter-spacing: .06em; text-transform: uppercase; color: var(--ink-64); }
    .counter { margin: 0 0 10px; }
    .question { margin-bottom: 22px; }

    .choices { display: grid; grid-template-columns: 1fr auto 1fr; gap: 12px; align-items: stretch; }
    @media (max-width: 620px) { .choices { grid-template-columns: 1fr; } }
    .choice {
      display: flex; flex-direction: column; gap: 10px; text-align: left;
      font: inherit; color: var(--ink); cursor: pointer;
      background: var(--paper); border: 1px solid var(--ink-50); border-radius: 16px;
      padding: 18px; min-height: 180px;
      transition: border-color .2s ease, background .2s ease;
    }
    .choice:hover { border-color: var(--ink); }
    .choice.hard { background: rgba(192, 65, 36, 0.06); border-color: var(--rust); }
    .choice.hard:hover { background: rgba(192, 65, 36, 0.12); }
    .choice.hard .tag, .choice.hard .line, .choice.hard .caption { color: var(--rust-ink); }
    .soft .line { font-family: var(--serif); font-size: 22px; line-height: 1.25; }
    .hard .line { font-family: var(--mono); font-weight: 700; font-size: 18px; line-height: 1.3; letter-spacing: .03em; }
    .caption { margin-top: auto; font-style: italic; font-size: 15px; color: var(--ink-64); }
    .or { align-self: center; justify-self: center; font-family: var(--serif); font-style: italic; color: var(--ink-64); }
    .skip {
      margin-top: 18px; background: none; border: none; padding: 6px 0; cursor: pointer;
      font: inherit; font-size: 15px; color: var(--ink-70); text-decoration: underline;
    }
    @media (prefers-reduced-motion: reduce) { .choice { transition: none; } }

    .who { display: flex; align-items: center; gap: 14px; }
    .crest {
      flex: none; width: 52px; height: 52px; display: grid; place-items: center;
      color: var(--cream); font-family: var(--mono); font-weight: 500; font-size: 20px;
    }
    .crest.small { width: 36px; height: 36px; font-size: 14px; }
    .circle { border-radius: 50%; }
    .rounded { border-radius: 12px; }
    .square { border-radius: 3px; }
    .role { font-weight: 400; color: var(--ink-64); font-size: .7em; }
    .sample { margin: 18px 0 0; font-family: var(--serif); font-size: clamp(22px, 3vw, 28px); line-height: 1.3; color: var(--ink); }
    .team-h { margin: 34px 0 12px; font-weight: 400; }
    .team { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; }
    .team li { display: flex; gap: 12px; align-items: flex-start; font-size: 16px; }
    .team .role { font-size: 14px; }
    .join-lead { margin: 34px 0 0; color: var(--ink); }
    .restart { margin-top: 22px; }
    .note { margin-top: 40px; text-transform: none; letter-spacing: .01em; }
  `],
})
export class Quiz implements OnInit {
  private readonly seo = inject(SeoService);
  private readonly injector = inject(Injector);

  readonly copy = QUIZ;
  readonly cta = CTA;
  readonly total = TONE_TEST_CARDS.length;

  readonly index = signal(0);
  readonly hardCount = signal(0);
  readonly match = signal<Personality | null>(null);

  readonly card = computed(() => TONE_TEST_CARDS[this.index()]);
  readonly others = computed(() => PERSONALITIES.filter((p) => p.slug !== this.match()?.slug));

  private readonly resultHeading = viewChild<ElementRef<HTMLElement>>('resultHeading');
  private readonly question = viewChild<ElementRef<HTMLElement>>('question');

  ngOnInit(): void {
    this.seo.apply({
      title: `Mentor quiz — ${BRAND.name}`,
      description: QUIZ.description,
      path: 'quiz',
    });
  }

  /** Same tally as the app's tone-test screen. */
  choose(isHard: boolean): void {
    const hard = this.hardCount() + (isHard ? 1 : 0);
    const answered = this.index() + 1;
    if (answered >= this.total) {
      this.finish(hard, answered);
      return;
    }
    this.hardCount.set(hard);
    this.index.set(answered);
  }

  finish(hard: number, answered: number): void {
    this.match.set(recommendPersonality(hard, answered));
    this.focusAfterRender(() => this.resultHeading());
  }

  restart(): void {
    this.index.set(0);
    this.hardCount.set(0);
    this.match.set(null);
    this.focusAfterRender(() => this.question());
  }

  // Browser-only (afterNextRender never runs during prerender).
  private focusAfterRender(target: () => ElementRef<HTMLElement> | undefined): void {
    afterNextRender(() => target()?.nativeElement.focus(), { injector: this.injector });
  }
}
