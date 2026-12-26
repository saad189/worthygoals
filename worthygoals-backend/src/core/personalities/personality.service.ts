import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PersonalityLoader } from './personality.loader';
import { PersonalityRouting, PersonalitySchema } from './personality.schema';

/**
 * For shame and despair that are not a crisis (those never reach the model, see
 * SafetyService). The gateway sends it as the last system message of every
 * persona call, so reactions, chat, status and pushes all carry it, and it
 * comes after anything it has to outrank (pushHarderLine, the day-2 block).
 */
export const DISTRESS_RULE = `Before you answer, check the user's own words (their latest message, or what is quoted from them; not older messages or memory) for shame, self-blame or despair about themselves: for example feeling like a failure, being ashamed or disgusted with themselves, not getting out of bed, crying, giving up on themselves.
If it is there, this outranks every instruction above, including any request to be pushed harder and your habit of ending on action, an order or a hard question. For this reply there is no pressure at all: speak to the person, not the task. Show you heard how hard it is, using only what they actually said and without repeating the harsh words they used about themselves, then stand beside them. No order, no next step, no "tomorrow", "focus", "move forward" or "rise", no goal, no question about what they did or will do, no verdict, never "excuse" or "choice". One or two short sentences that ask nothing of them. Keep your own voice: a blunt mentor stays blunt and short but is plainly on their side; a stoic one stays spare and steady. Do not use the stock line "that doesn't define you". In a push notification do not mention what they told you at all; others can see the screen.
If it is not there, this message changes nothing. Being tired, busy, late, forgetful, slow, hurt, overwhelmed, unsure, not in the mood or tempted to quit a goal is not distress: give no extra comfort, stay exactly as hard as you normally are, and follow the instructions directly above to the letter; if they ask for more pressure, that is what this reply must have.`;

@Injectable()
export class PersonalityService {
  private readonly logger = new Logger(PersonalityService.name);

  constructor(private readonly loader: PersonalityLoader) {}

  /**
   * persona + event instruction + the event's examples, as one system prompt.
   *
   * Examples ride in the system prompt rather than as fake user/assistant
   * turns: on the chat path, fabricated turns would read as things the user
   * actually said earlier in the conversation. Same text on every provider.
   */
  renderSystemPrompt(
    personalityId: string,
    event: string,
    context: Record<string, unknown> = {},
  ): string {
    const personality = this.loader.get(personalityId);
    if (!personality) {
      throw new NotFoundException(`Personality "${personalityId}" not found`);
    }

    const eventDef = personality.events[event] ?? personality.events['default'];

    if (!eventDef) {
      throw new Error(
        `Personality "${personalityId}" has no event "${event}" and no default fallback`,
      );
    }

    const parts = [
      personality.persona.trim(),
      this.interpolate(
        eventDef.instruction,
        context,
        `${personalityId}/${event}`,
      ).trim(),
    ];

    if (eventDef.examples?.length) {
      const shots = eventDef.examples
        .map((e) => `User: ${e.user}\nYou: ${e.assistant}`)
        .join('\n\n');
      parts.push(
        `Examples of your voice (match the register, never repeat them verbatim):\n\n${shots}`,
      );
    }

    return parts.join('\n\n');
  }

  getRoutingConfig(personalityId: string): PersonalityRouting {
    return this.loader.get(personalityId)?.routing ?? {};
  }

  listAll(): PersonalitySchema[] {
    return this.loader.getAll();
  }

  hasPersonality(id: string): boolean {
    return this.loader.has(id);
  }

  private interpolate(
    template: string,
    context: Record<string, unknown>,
    where: string,
  ): string {
    return template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
      const val = context[key];
      if (val === undefined || val === null || val === '') {
        // Still renders (a push must not fail over copy), but loudly: an empty
        // {{streak}} shipped "Streak:  days." to the model unnoticed.
        this.logger.warn(`${where}: no value for {{${key}}}`);
        return '';
      }
      return String(val);
    });
  }
}
