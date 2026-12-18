import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Quiz } from './quiz';
import { TONE_TEST_CARDS } from '../../data/mentor-match';

describe('Quiz', () => {
  const setup = async () => {
    await TestBed.configureTestingModule({
      imports: [Quiz],
      providers: [provideRouter([])],
    }).compileComponents();
    const fixture = TestBed.createComponent(Quiz);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const click = async (selector: string) => {
      el.querySelector<HTMLButtonElement>(selector)!.click();
      await fixture.whenStable();
    };
    return { el, click };
  };

  it('walks the deck one card at a time, keeping focus on the same button', async () => {
    const { el, click } = await setup();
    expect(el.querySelector('.counter')?.textContent).toContain(`Question 1 of ${TONE_TEST_CARDS.length}`);

    const hard = el.querySelector<HTMLButtonElement>('.choice.hard')!;
    await click('.choice.hard');

    expect(el.querySelector('.counter')?.textContent).toContain('Question 2 of');
    expect(el.querySelector('.choice.hard')).toBe(hard);
    expect(hard.textContent).toContain(TONE_TEST_CARDS[1].hard);
  });

  it('all-hard answers end on Goggs, with the other two on the team and the waitlist form', async () => {
    const { el, click } = await setup();
    for (const _ of TONE_TEST_CARDS) await click('.choice.hard');

    const heading = el.querySelector<HTMLElement>('#quiz-result-h')!;
    expect(heading.textContent).toContain('Goggs');
    expect(document.activeElement).toBe(heading);
    expect(el.querySelector('.sample')?.textContent).toContain("NO EXCUSES. WHO'S GOT NEXT?");
    const team = el.querySelector('.team')!.textContent!;
    expect(team).toContain('Lyra · the steady one');
    expect(team).toContain('Marcus · the lieutenant');
    expect(el.querySelector('wg-email-capture input[type=email]')).toBeTruthy();
  });

  it('skip before answering matches Marcus, and restart returns to card one', async () => {
    const { el, click } = await setup();
    await click('.skip');
    expect(el.querySelector('#quiz-result-h')?.textContent).toContain('Marcus');

    await click('.restart');
    expect(el.querySelector('.counter')?.textContent).toContain('Question 1 of');
  });
});
