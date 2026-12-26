import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, IsNull } from 'typeorm';
import { Mentor as MentorEntity } from 'src/database/models';
import { Conversation } from 'src/database/models/conversation.entity';
import { Message } from 'src/database/models/message.entity';
import { ConversationSummary } from 'src/database/models/conversation-summary.entity';
import { MessageRole } from 'src/common/constants';
import { ChatMessage } from './gateway/types';
import { AiGatewayService } from './gateway/ai-gateway.service';
import { PersonalityService } from 'src/core/personalities/personality.service';

const CHAT_MAX_TOKENS = 400;

@Injectable()
export class AgentService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AgentService.name);

  constructor(
    @InjectRepository(MentorEntity)
    private readonly mentorRepository: Repository<MentorEntity>,
    @InjectRepository(Conversation)
    private readonly conversationRepository: Repository<Conversation>,
    @InjectRepository(Message)
    private readonly messageRepository: Repository<Message>,
    @InjectRepository(ConversationSummary)
    private readonly conversationSummaryRepository: Repository<ConversationSummary>,
    private readonly gateway: AiGatewayService,
    @Optional() private readonly personalityService?: PersonalityService,
  ) {}

  // onApplicationBootstrap, not onModuleInit: this validates against
  // PersonalityLoader's map, which that loader fills in its OWN onModuleInit.
  // Nest gave no ordering guarantee between the two (PersonalityService is
  // @Optional() here), and AgentService ran first — so every boot reported all
  // mentors invalid, and a genuine mismatch could never be distinguished from
  // the noise. onApplicationBootstrap runs after every module has initialized.
  async onApplicationBootstrap(): Promise<void> {
    if (!this.personalityService) {
      // M-3: optional for tests only — a missing wiring must be loud.
      this.logger.warn(
        'PersonalityService not injected — mentor personality mappings cannot be validated',
      );
    }
    await this.validatePersonalityMappings();
  }

  async validatePersonalityMappings(): Promise<{
    valid: string[];
    missing: string[];
    invalid: string[];
  }> {
    const activeMentors = await this.mentorRepository.find({
      where: { isActive: true },
      select: ['slug', 'personalityId'],
    });

    // A fresh database has no mentors (seeding is not run at boot). Warn, do
    // not throw: the API is otherwise usable and the fix is one command.
    if (activeMentors.length === 0) {
      this.logger.warn(
        'No active mentors in the database — the mentor roster is empty. Seed it with `npm run seed:dist` (see docs/ENV.md, "Seeding a new environment").',
      );
    }

    const valid: string[] = [];
    const missing: string[] = [];
    const invalid: string[] = [];

    for (const mentor of activeMentors) {
      if (!mentor.personalityId) {
        missing.push(mentor.slug);
        this.logger.warn(
          `Mentor "${mentor.slug}" has no personalityId — YAML runtime will not engage for this mentor`,
        );
      } else if (
        this.personalityService &&
        !this.personalityService.hasPersonality(mentor.personalityId)
      ) {
        invalid.push(mentor.slug);
        this.logger.warn(
          `Mentor "${mentor.slug}" has personalityId "${mentor.personalityId}" but no matching YAML personality exists`,
        );
      } else {
        valid.push(mentor.slug);
      }
    }

    return { valid, missing, invalid };
  }

  /**
   * Only for mentors with no YAML personality — the retired legacy roster,
   * still reachable through old conversations. Seeded mentors get their voice
   * from the persona YAML, injected by the gateway.
   */
  buildAgentInstructions(mentor: MentorEntity): string {
    const traitLine = mentor.personalityTraits
      ? `Traits JSON: ${JSON.stringify(mentor.personalityTraits)}`
      : '';

    const personalityPrompt = mentor.promptBlocks?.systemPrompt ?? '';
    const behaviorPrompt = mentor.promptBlocks?.behaviorPrompt ?? '';
    const safetyPrompt = mentor.promptBlocks?.safetyPrompt ?? '';
    const contextPrompt = mentor.promptBlocks?.contextPrompt ?? '';

    return `
You are ${mentor.name}, an AI mentor in the WorthyGoals app.

Personality:
${personalityPrompt}

Behavior rules:
- Be consistent with the personality above.
- Ask 1 focused question when user intent is unclear.
- Keep answers actionable and step-by-step when the user asks for implementation help.

${behaviorPrompt}

${contextPrompt}

${safetyPrompt}

${traitLine}
`.trim();
  }

  private messageToChatParam(message: Message): ChatMessage | null {
    const content =
      message.text ??
      (message.content ? JSON.stringify(message.content) : null) ??
      '';

    if (!content) return null;

    if (message.role === MessageRole.USER) return { role: 'user', content };
    if (message.role === MessageRole.MENTOR)
      return { role: 'assistant', content };
    if (message.role === MessageRole.SYSTEM) return { role: 'system', content };

    return { role: 'system', content };
  }

  async generateMentorReply(params: {
    conversationId: string;
    userId: number;
    recentLimit?: number;
    onChunk?: (chunk: string) => void;
  }): Promise<{
    replyText: string;
    model: string;
    provider: string;
    tokensIn: number | null;
    tokensOut: number | null;
    personalityId: string | null;
  }> {
    const conversation = await this.conversationRepository.findOne({
      where: { id: params.conversationId },
      select: { id: true, userId: true, mentorId: true },
    });

    if (!conversation) {
      throw new NotFoundException(
        `Conversation ${params.conversationId} not found`,
      );
    }

    if (conversation.userId !== params.userId) {
      throw new BadRequestException('Conversation does not belong to user');
    }

    const mentor = await this.mentorRepository.findOne({
      where: { id: conversation.mentorId },
    });

    if (!mentor) {
      throw new NotFoundException(`Mentor ${conversation.mentorId} not found`);
    }

    const [latestSummary, recentMessages] = await Promise.all([
      this.conversationSummaryRepository.findOne({
        where: { conversationId: conversation.id },
        order: { createdAt: 'DESC' },
      }),
      this.messageRepository.find({
        where: { conversationId: conversation.id, archivedAt: IsNull() },
        order: { createdAt: 'DESC' },
        take: params.recentLimit ?? 30,
      }),
    ]);

    // A personality mentor's voice comes from its YAML, which the gateway
    // puts first; sending the DB prompt as well would give the model two
    // competing personas.
    const messages: ChatMessage[] = mentor.personalityId
      ? []
      : [{ role: 'system', content: this.buildAgentInstructions(mentor) }];

    if (latestSummary?.summaryText) {
      messages.push({
        role: 'system',
        content: `Conversation summary (may be partial/outdated):\n${latestSummary.summaryText}`,
      });
    }

    const chronological = recentMessages.reverse();
    for (const m of chronological) {
      const param = this.messageToChatParam(m);
      if (param) messages.push(param);
    }

    // No model/temperature here: the gateway applies the persona's
    // provider-neutral routing. Passing the YAML's old `gpt-4o-mini` sent an
    // OpenAI id to Anthropic whenever it was the active provider.
    const gatewayReq = {
      userId: params.userId,
      feature: 'chat',
      messages,
      personalityId: mentor.personalityId ?? undefined,
      event: 'chat',
      // The persona's own limit is for one-line reactions: it cut a longer
      // answer mid-sentence. The prompt, not this, keeps chat short. A legacy
      // mentor has no limit to raise.
      // ponytail: a fixed ceiling, an answer over 400 tokens is still cut.
      maxTokens: mentor.personalityId ? CHAT_MAX_TOKENS : undefined,
    };

    const result = params.onChunk
      ? await this.gateway.chatStream(gatewayReq, params.onChunk)
      : await this.gateway.chat(gatewayReq);

    return {
      replyText: result.text,
      model: result.model,
      provider: result.provider,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      personalityId: mentor.personalityId ?? null,
    };
  }
}
