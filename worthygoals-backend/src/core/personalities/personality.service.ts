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
If it is there, this outranks every instruction above, including any request to be pushed harder and your habit of ending on action, an order or a hard question. This reply carries no pressure at all. Do two things in one or two short sentences, then stop: name how heavy this is, staying true to what they said, and stand with them. Say it the way only you would, not in stock phrases. Do not list back what they did or did not do, and do not repeat the harsh words they used about themselves. Never mention the task, the goal, what comes next or how they should respond to this. Never tell them it is theirs to bear, or to do, face, learn, acknowledge, focus on or keep going with anything. Ask nothing. No verdict, never "excuse" or "choice", and not "that doesn't define you". In a push notification others can see the screen: skip the first thing, give no hint that anything is hard or heavy, and only say you are there.
If it is not there, or you were given no words of theirs (a push for everyone, a weekly count), this message changes nothing: no comfort, no "you are not alone". Being tired, busy, late, forgetful, slow, hurt, overwhelmed, unsure, not in the mood, tempted to quit or give up on a goal, or having had a hard conversation is not distress: give no extra comfort, stay exactly as hard as you normally are, and follow the instructions directly above to the letter; if they ask for more pressure, that is what this reply must have.`;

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
