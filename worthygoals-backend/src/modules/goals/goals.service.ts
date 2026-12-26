import { parseLimit } from 'src/common/pagination';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { Goal, Mentor, Task } from 'src/database/models';
import { AiGatewayService } from 'src/core/ai/gateway/ai-gateway.service';
import {
  GoalCategory,
  GoalStatus,
  TaskRepeatFrequency,
  TaskStatus,
} from 'src/common/constants';
import { UsersService } from '../users/users.service';
import { dueOnDay, localDay } from 'src/common/timezone';
import {
  lockChains,
  nextDueOn,
  nextOccurrence,
  removeOccurrences,
} from '../tasks/task-chain';
import { CreateGoalDto } from './dto/create-goal.dto';
import { UpdateGoalDto } from './dto/update-goal.dto';
import { ResponseGoalDto } from './dto/response-goal.dto';
import { ProposeGoalDto } from './dto/propose-goal.dto';
import { GoalProposalDto } from './dto/goal-proposal.dto';

// Prompt is date-aware: without today's date the model grounds relative
// timeframes ("by month end", "in 3 weeks") against its training era and emits
// dates in the past (e.g. 2023-10-31). `today` is passed in at call time.
const buildProposalPrompt = (today: string) =>
  `You are a goal-structuring assistant. Today's date is ${today}. The user gives you a free-form ambition. Return a JSON object with exactly these fields — omit a field only if you genuinely cannot infer it:
- title: string (concise, action-oriented, ≤60 chars)
- description: string (one sentence expanding on the goal)
- costText: string (what the user will have to give up or endure)
- benefitText: string (the concrete reward when achieved)
- failureText: string (what is lost if they quit)
- deadline: ISO 8601 date string (YYYY-MM-DD), always in the future relative to today's date, if a timeframe is implied
- repeatRule: object like {"frequency":"daily"} or {"frequency":"weekly","days":[1,3,6]} if regularity is implied
- category: one of ${Object.values(GoalCategory).join(' | ')} (knowledge: reading, studying, learning a skill; spiritual: faith, prayer, meditation, gratitude; power: body, health, and anything that is neither of those, such as habits, money, work or people)

Return ONLY valid JSON — no prose, no markdown fences.`;

/**
 * The outermost {...} of a reply. Claude tends to wrap JSON in ```json fences
 * despite the prompt, which JSON.parse rejects.
 */
export const extractJsonObject = (text: string): string =>
  text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1) || text;

const str = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;

// Near-misses the model still emits (the old prompt asked for SPIRIT).
const CATEGORY_ALIASES = new Map<string, GoalCategory>([
  ['spirit', GoalCategory.SPIRITUAL],
  ['spirituality', GoalCategory.SPIRITUAL],
]);

/** Case/whitespace-insensitive match to GoalCategory; anything else → undefined. */
const toCategory = (v: unknown): GoalCategory | undefined => {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return (Object.values(GoalCategory) as string[]).includes(s)
    ? (s as GoalCategory)
    : CATEGORY_ALIASES.get(s);
};

/**
 * Take only well-typed fields from the model's JSON. It was cast straight to
 * GoalProposalDto, so `{"title": 42}`, `{}` or `[]` came back as a "valid"
 * proposal; malformed JSON was handled, the wrong shape was not. Lengths match
 * CreateGoalDto, so an accepted proposal always passes validation on create.
 */
export function toProposal(
  raw: unknown,
  fallbackTitle: string,
): GoalProposalDto {
  const o =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const repeatRule =
    o.repeatRule &&
    typeof o.repeatRule === 'object' &&
    !Array.isArray(o.repeatRule)
      ? (o.repeatRule as Record<string, unknown>)
      : undefined;
  return {
    title: str(o.title, 255) ?? fallbackTitle,
    description: str(o.description, 2000),
    costText: str(o.costText, 1000),
    benefitText: str(o.benefitText, 1000),
    failureText: str(o.failureText, 1000),
    deadline: str(o.deadline, 40),
    category: toCategory(o.category),
    repeatRule,
  };
}

// The texts a user can empty on goal edit.
const CLEARABLE = [
  'description',
  'costText',
  'benefitText',
  'failureText',
] as const;

@Injectable()
export class GoalsService {
  private readonly logger = new Logger(GoalsService.name);

  constructor(
    @InjectRepository(Goal)
    private readonly goalRepository: Repository<Goal>,
    @InjectRepository(Task)
    private readonly taskRepository: Repository<Task>,
    private readonly usersService: UsersService,
    private readonly gateway: AiGatewayService,
  ) {}

  async propose(sub: string, dto: ProposeGoalDto): Promise<GoalProposalDto> {
    const user = await this.usersService.findByAccountSub(sub);
    if (!user) throw new NotFoundException('User not found');

    const today = localDay(user.timezone);
    const response = await this.gateway.chat({
      userId: user.id,
      feature: 'goal_propose',
      quality: 'high',
      maxTokens: 512,
      temperature: 0.4,
      messages: [
        { role: 'system', content: buildProposalPrompt(today) },
        { role: 'user', content: dto.raw },
      ],
    });

    let raw: unknown;
    try {
      raw = JSON.parse(extractJsonObject(response.text));
    } catch {
      this.logger.warn(
        'Goal proposal JSON parse failed, returning minimal proposal',
      );
      raw = {};
    }
    const parsed = toProposal(raw, dto.raw.slice(0, 60));

    // Belt-and-braces: never hand back a malformed or past deadline even if the
    // model ignores the grounding instruction.
    if (
      parsed.deadline &&
      (isNaN(Date.parse(parsed.deadline)) || parsed.deadline < today)
    ) {
      parsed.deadline = undefined;
    }

    return parsed;
  }

  async create(sub: string, dto: CreateGoalDto): Promise<ResponseGoalDto> {
    const user = await this.usersService.findByAccountSub(sub);
    if (!user) throw new NotFoundException('User not found');
    await this.assertMentorExists(dto.mentorId);
    // One transaction: a failed seed used to leave the goal saved behind a
    // 500, and the user's retry created it twice.
    const saved = await this.goalRepository.manager.transaction(async (em) => {
      const goal = await em.save(em.create(Goal, { ...dto, userId: user.id }));
      await this.seedFirstTask(goal, user.timezone, em);
      return goal;
    });
    return this.toDto(saved);
  }

  /** An unknown id was a foreign-key 500. A goal may also have no mentor. */
  private async assertMentorExists(id?: number | null): Promise<void> {
    if (id == null) return;
    if (!(await this.goalRepository.manager.existsBy(Mentor, { id }))) {
      throw new NotFoundException('Mentor not found');
    }
  }

  // ponytail: seed ONE actionable task from the goal's AI-proposed repeatRule so
  // a new goal isn't empty (today screen + goal detail have something to do). The
  // recurring scheduler (materializeRecurringTasks) spins up every occurrence
  // after this first one is completed. Deliberately NOT a full task breakdown:
  // multi-step decomposition is left for a future second-AI pass that would
  // break a goal into a concrete task list.
  // See progress-report.html "Goal→task seeding" note for the upgrade path.
  private async seedFirstTask(
    goal: Goal,
    timezone: string,
    em: EntityManager,
  ): Promise<void> {
    // No recognisable cadence (the user left "how often" at once) still gets one
    // one-off task, so a new goal has something to do today.
    // NONE is excluded from roll-forward, so this stays a single task.
    const frequency =
      this.mapRepeatFrequency(goal.repeatRule) ?? TaskRepeatFrequency.NONE;

    await em.save(
      em.create(Task, {
        goalId: goal.id,
        title: goal.title,
        description: goal.description,
        repeatFrequency: frequency,
        // Due on the user's today so it lands on the today screen.
        ...dueOnDay(localDay(timezone), timezone),
      }),
    );
  }

  private mapRepeatFrequency(
    repeatRule?: Record<string, unknown>,
  ): TaskRepeatFrequency | null {
    const raw = repeatRule?.frequency;
    if (typeof raw !== 'string') return null;
    const match = raw.toLowerCase();
    // ponytail: only honours frequency; weekly `days:[...]` targeting is a
    // refinement for the advanced version, first task just lands today.
    return (Object.values(TaskRepeatFrequency) as string[]).includes(match) &&
      match !== String(TaskRepeatFrequency.NONE)
      ? (match as TaskRepeatFrequency)
      : null;
  }

  async findAllForUser(
    sub: string,
    limit?: string,
  ): Promise<ResponseGoalDto[]> {
    const user = await this.usersService.findByAccountSub(sub);
    if (!user) throw new NotFoundException('User not found');
    const goals = await this.goalRepository.find({
      where: { userId: user.id },
      order: { createdAt: 'DESC' },
      take: parseLimit(limit, { fallback: 100, max: 200 }),
    });
    return goals.map((g) => this.toDto(g));
  }

  async findOne(id: string, sub: string): Promise<ResponseGoalDto> {
    const user = await this.usersService.findByAccountSub(sub);
    if (!user) throw new NotFoundException('User not found');
    const goal = await this.goalRepository.findOne({ where: { id } });
    if (!goal) throw new NotFoundException(`Goal ${id} not found`);
    if (goal.userId !== user.id) throw new ForbiddenException();
    return this.toDto(goal);
  }

  async update(
    id: string,
    sub: string,
    dto: UpdateGoalDto,
  ): Promise<ResponseGoalDto> {
    const user = await this.usersService.findByAccountSub(sub);
    if (!user) throw new NotFoundException('User not found');
    const goal = await this.goalRepository.findOne({ where: { id } });
    if (!goal) throw new NotFoundException(`Goal ${id} not found`);
    if (goal.userId !== user.id) throw new ForbiddenException();
    await this.assertMentorExists(dto.mentorId);
    // Pause (paused) and Let it go (archived) need nothing beyond the status:
    // every surface that schedules or shows work reads active goals only.
    // Coming back does — see resumeTasks.
    const resuming =
      dto.status === GoalStatus.ACTIVE && goal.status !== GoalStatus.ACTIVE;
    // Easing off is the user's to do any time; more pressure is only ever
    // earned through "Push harder", which also caps it.
    if ((dto.pushLevel ?? 0) > goal.pushLevel) {
      throw new BadRequestException('pushLevel can only be lowered');
    }
    const oldTitle = goal.title;
    // An emptied text is stored as if it had never been written.
    const cleared = Object.fromEntries(
      CLEARABLE.filter((k) => dto[k]?.trim() === '').map((k) => [k, null]),
    );
    this.goalRepository.merge(goal, {
      ...dto,
      ...cleared,
    } as unknown as Partial<Goal>);
    const renamed = goal.title !== oldTitle;
    const saved = await this.goalRepository.manager.transaction(async (em) => {
      if (resuming || renamed) await lockChains(em);
      const g = await em.save(goal);
      if (resuming) await this.resumeTasks(g, user.timezone, em);
      if (renamed) await this.renameTasks(g, oldTitle, user.timezone, em);
      return g;
    });
    return this.toDto(saved);
  }

  /**
   * A paused or let-go goal comes back with exactly one thing to do today per
   * habit — not a pile of the days it sat out.
   *
   * While it was away nothing rolled forward, so its newest task is stranded
   * in the past. An unanswered one moves to today; an answered one that
   * repeats gets its next occurrence today. The older unanswered ones go: they
   * were never answered, and they'd otherwise read as misses the user didn't
   * make. A habit whose newest task is today or later is left alone.
   */
  private async resumeTasks(
    goal: Goal,
    timezone: string,
    em: EntityManager,
  ): Promise<void> {
    const today = localDay(timezone);
    const tasks = await em.find(Task, {
      where: { goalId: goal.id },
      order: { occurrenceIndex: 'DESC', createdAt: 'DESC' },
      // An answer landing meanwhile (the app syncs offline ones as it opens)
      // would otherwise be undone by the save below, or deleted as unanswered.
      lock: { mode: 'pessimistic_write' },
    });
    const parents = new Set(tasks.map((t) => t.parentTaskId));
    const older: Task[] = [];
    for (const task of tasks) {
      if (!task.dueOn || task.dueOn >= today) continue;
      const pending = task.status === TaskStatus.PENDING;
      if (parents.has(task.id)) {
        if (pending) older.push(task);
      } else if (pending) {
        await em.save(Object.assign(task, dueOnDay(today, timezone)));
      } else if (task.repeatFrequency !== TaskRepeatFrequency.NONE) {
        await em.save(em.create(Task, nextOccurrence(task, today, timezone)));
      }
    }
    if (older.length) await removeOccurrences(em, older);
  }

  /**
   * Tasks are seeded with the goal's title, so the ones still to do follow a
   * rename. A title the user gave a task, and tasks already answered, stay.
   *
   * Each occurrence copies its title from the one before, so a habit whose
   * newest task is answered would go on under the old name: its next one is
   * created here, renamed, instead of by the hourly job.
   */
  private async renameTasks(
    goal: Goal,
    oldTitle: string,
    timezone: string,
    em: EntityManager,
  ): Promise<void> {
    await em.update(
      Task,
      { goalId: goal.id, title: oldTitle, status: TaskStatus.PENDING },
      { title: goal.title },
    );
    const today = localDay(timezone);
    const tasks = await em.find(Task, { where: { goalId: goal.id } });
    const parents = new Set(tasks.map((t) => t.parentTaskId));
    for (const task of tasks) {
      // Still under the old title after the update above: answered.
      if (
        task.title !== oldTitle ||
        task.repeatFrequency === TaskRepeatFrequency.NONE ||
        parents.has(task.id)
      )
        continue;
      const dueOn = nextDueOn(task.dueOn ?? today, task.repeatFrequency, today);
      await em.save(
        em.create(Task, {
          ...nextOccurrence(task, dueOn, timezone),
          title: goal.title,
        }),
      );
    }
  }

  async remove(id: string, sub: string): Promise<void> {
    const user = await this.usersService.findByAccountSub(sub);
    if (!user) throw new NotFoundException('User not found');
    const goal = await this.goalRepository.findOne({ where: { id } });
    if (!goal) throw new NotFoundException(`Goal ${id} not found`);
    if (goal.userId !== user.id) throw new ForbiddenException();
    await this.goalRepository.remove(goal);
  }

  private toDto(goal: Goal): ResponseGoalDto {
    const {
      id,
      userId,
      mentorId,
      title,
      description,
      category,
      status,
      costText,
      benefitText,
      failureText,
      deadline,
      repeatRule,
      stakeAmount,
      pushLevel,
      imageUri,
      createdAt,
      updatedAt,
    } = goal;
    return {
      id,
      userId,
      mentorId,
      title,
      description,
      category,
      status,
      costText,
      benefitText,
      failureText,
      deadline,
      repeatRule,
      stakeAmount: stakeAmount ?? undefined,
      pushLevel,
      imageUri,
      createdAt,
      updatedAt,
    };
  }
}
