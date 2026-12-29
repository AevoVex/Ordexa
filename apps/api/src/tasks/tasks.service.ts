import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type {
  CreateTask,
  CreateTaskComment,
  Task,
  TaskComment,
  TaskCommentPage,
  TaskListQuery,
  TaskPage,
  TaskPageQuery,
  TaskPersonInput,
  TaskStatus,
  UpdateTask,
} from "@ordexa/contracts";
import { Prisma } from "@ordexa/database";
import { PrismaService } from "../prisma/prisma.service";

type ReplyChanges = { status?: TaskStatus; listName?: string; usernames: string[] };
type NumberedReply = { position: number; text: string; changes: ReplyChanges };
type PlanContext = { scope: string; date: string; messageId: number; postedDay: string };

export function forumTasks(chatId: number): Prisma.TaskWhereInput {
  // Tasks created through REST belong to the shared task list of the configured forum.
  return { OR: [{ sourceKey: null }, { sourceKey: { startsWith: `telegram:${chatId}:` } }] };
}

const taskInclude = {
  assignees: { orderBy: { assigneeKey: "asc" }, select: { assigneeKey: true, displayName: true } },
} satisfies Prisma.TaskInclude;

function toTask(row: Prisma.TaskGetPayload<{ include: typeof taskInclude }>): Task {
  const { id, number, title, description, status, photoFileId, createdAt, updatedAt } = row;
  const assignees = row.assignees.map(({ assigneeKey, displayName }) =>
    assigneeKey.startsWith("@") ? { username: assigneeKey } : { telegramId: assigneeKey, displayName });
  return { id, number, title, description, status, photoFileId, listName: row.listName, assignees, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() };
}

function toComment(row: Prisma.TaskCommentGetPayload<object>): TaskComment {
  const { id, text, telegramId, displayName, createdAt } = row;
  return { id, text, photoFileId: row.photoFileId, author: { telegramId, displayName }, createdAt: createdAt.toISOString() };
}

@Injectable()
export class TasksService {
  constructor(private readonly db: PrismaService) {}

  async create(input: CreateTask, sourceKey?: string): Promise<Task> {
    if (sourceKey === undefined) {
      return toTask(await this.db.task.create({ data: input, include: taskInclude }));
    }

    await this.db.task.createMany({ data: { ...input, sourceKey }, skipDuplicates: true });
    return toTask(await this.db.task.findUniqueOrThrow({ where: { sourceKey }, include: taskInclude }));
  }

  async get(number: number): Promise<Task> {
    const task = await this.db.task.findUnique({ where: { number }, include: taskInclude });
    if (!task) throw new NotFoundException(`Task #${number} not found`);
    return toTask(task);
  }

  async createFromMessage(items: { input: CreateTask; usernames: string[]; position?: number }[], source: string, photoFileId?: string, plan?: PlanContext): Promise<Task[]> {
    return this.db.$transaction(async (tx) => {
      const result: Task[] = [];
      for (const [index, { input, usernames, position }] of items.entries()) {
        const sourceKey = items.length === 1 ? source : `${source}:item:${index + 1}`;
        const inserted = await tx.task.createMany({ data: { ...input, sourceKey, photoFileId, planItem: position,
          planScope: plan?.scope, planDate: plan?.date, planMessage: plan?.messageId, planPostedDay: plan?.postedDay }, skipDuplicates: true });
        const task = await tx.task.findUnique({ where: { sourceKey }, include: taskInclude });
        if (!task) throw new ConflictException(`Пункт ${position} уже есть в плане. Проверьте нумерацию.`);
        if (inserted.count && usernames.length) {
          await tx.taskAssignment.createMany({ data: usernames.map(assigneeKey => ({ taskId: task.id, assigneeKey })) });
          task.assignees = usernames.sort().map(assigneeKey => ({ assigneeKey, displayName: null }));
        }
        result.push(toTask(task));
      }
      return result;
    });
  }

  async findMessageTasks(source: string): Promise<number[]> {
    const tasks = await this.db.task.findMany({
      where: { OR: [{ sourceKey: source }, { sourceKey: { startsWith: `${source}:item:` } }] },
      select: { number: true, sourceKey: true },
    });
    const itemIndex = (key: string | null) => key === source ? 0 : Number(key?.slice(source.length + ":item:".length));
    return tasks.sort((a, b) => itemIndex(a.sourceKey) - itemIndex(b.sourceKey)).map(task => task.number);
  }

  async previousIntake(source: string, scope: string, messageId: number) {
    const saved = await this.db.task.findMany({ where: { OR: [{ sourceKey: source }, { sourceKey: { startsWith: source + ":item:" } }] },
      include: taskInclude, orderBy: { number: "asc" } });
    if (saved.length) return saved.map(toTask);
    const entry = await this.db.shiftReport.findUnique({ where: { scope_messageId: { scope, messageId } }, select: { id: true } });
    return entry ? [] : undefined;
  }

  async recordReply(number: number, input: CreateTaskComment, sourceKey: string,
    changes: ReplyChanges, photoFileId?: string): Promise<Task> {
    return this.db.$transaction(tx => this.saveReply(tx, number, input, sourceKey, changes, photoFileId));
  }

  async recordMessageReplies(entries: (NumberedReply & { number: number })[], author: TaskPersonInput, source: string, photo?: string) {
    return this.db.$transaction(async tx => {
      for (const entry of [...entries].sort((a, b) => a.number - b.number)) {
        await this.saveReply(tx, entry.number, { author, text: entry.text }, `${source}:reply:${entry.position}`, entry.changes, photo);
      }
    });
  }

  async recordPlanReplies(scope: string, date: string, entries: NumberedReply[],
    author: TaskPersonInput, source: string, photo?: string) {
    return this.db.$transaction(async tx => {
      const tasks = await tx.task.findMany({ where: { planScope: scope, planDate: date } });
      for (const entry of entries) {
        const task = tasks.find(task => task.planItem === entry.position);
        if (!task) throw new ConflictException(`В плане нет пункта ${entry.position}. Проверьте номер и отправьте ответ ещё раз.`);
        await this.saveReply(tx, task.number, { author, text: entry.text }, `${source}:reply:${entry.position}`, entry.changes, photo);
      }
    });
  }

  async sourcePlan(scope: string, messageId: number) {
    return this.db.task.findFirst({ where: { planScope: scope, planMessage: messageId }, select: { planDate: true } });
  }

  async recentPlan(scope: string, messageId: number) {
    return this.db.task.findFirst({ where: { planScope: scope, planMessage: { lte: messageId } },
      orderBy: [{ planMessage: "desc" }, { planItem: "desc" }], select: { planDate: true, planMessage: true, planItem: true, planPostedDay: true } });
  }

  async saveShiftReport(data: Prisma.ShiftReportCreateManyInput) {
    await this.db.shiftReport.createMany({ data, skipDuplicates: true });
  }

  async hasShiftReportBetween(scope: string, start: number, end: number) {
    return Boolean(await this.db.shiftReport.findFirst({ where: { scope, messageId: { gt: start, lt: end } }, select: { id: true } }));
  }

  async shiftReports(scope: string, day: string, after = 0) {
    return this.db.shiftReport.findMany({ where: { scope, day, messageId: { gt: after } }, orderBy: { messageId: "asc" }, take: 11 });
  }

  private async saveReply(tx: Prisma.TransactionClient, number: number, input: CreateTaskComment,
    sourceKey: string, changes: ReplyChanges, photoFileId?: string) {
      const taskId = await this.requireId(number, tx);
      const inserted = await tx.taskComment.createMany({
        data: { taskId, ...input.author, text: input.text, sourceKey, photoFileId }, skipDuplicates: true,
      });
      if (inserted.count && (changes.status || changes.listName)) {
        await tx.task.update({ where: { id: taskId }, data: { status: changes.status, listName: changes.listName } });
      }
      if (inserted.count && changes.usernames.length) {
        await tx.taskAssignment.createMany({ data: changes.usernames.map(assigneeKey => ({ taskId, assigneeKey })), skipDuplicates: true });
      }
      return toTask(await tx.task.findUniqueOrThrow({ where: { id: taskId }, include: taskInclude }));
  }

  async list({ status, listName, before, limit }: TaskListQuery): Promise<TaskPage> {
    const tasks = await this.db.task.findMany({
      where: { status, listName, number: before === undefined ? undefined : { lt: before } },
      orderBy: { number: "desc" },
      take: limit + 1,
      include: taskInclude,
    });
    const items = tasks.slice(0, limit).map(toTask);
    return { items, nextBefore: tasks.length > limit ? tasks[limit - 1].number : null };
  }

  async forumPage(chatId: number, options: { listName?: string; before?: number; after?: number; today?: string; backlog?: boolean }) {
    const { listName, before, after, today, backlog } = options;
    const where: Prisma.TaskWhereInput = {
      ...forumTasks(chatId), listName, planDate: today, number: before ? { lt: before } : undefined,
      status: backlog ? "BACKLOG" : today ? { in: ["TODO", "IN_PROGRESS", "BLOCKED", "REVIEW"] } : undefined,
    };
    if (after) {
      const cursor = await this.db.task.findFirst({ where: { ...forumTasks(chatId), number: after }, select: { planDate: true } });
      if (!cursor) throw new NotFoundException();
      const next = { planDate: cursor.planDate, number: { gt: after } };
      where.AND = cursor.planDate ? { OR: [next, { planDate: { lt: cursor.planDate } }, { planDate: null }] } : next;
    }
    return this.db.task.findMany({ where, orderBy: [{ planDate: { sort: "desc", nulls: "last" } }, { number: "asc" }],
      select: { planDate: true, planItem: true, number: true, title: true, status: true }, take: 11 });
  }

  async clearBacklog(chatId: number, listName?: string) {
    const result = await this.db.task.updateMany({ where: { ...forumTasks(chatId), status: "BACKLOG", listName }, data: { status: "CANCELLED" } });
    return result.count;
  }

  async update(number: number, input: UpdateTask): Promise<Task> {
    try {
      return toTask(await this.db.task.update({ where: { number }, data: input, include: taskInclude }));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        throw new NotFoundException(`Task #${number} not found`);
      }
      throw error;
    }
  }

  async assign(number: number, person: TaskPersonInput | { username: string }): Promise<Task> {
    return this.db.$transaction(async (tx) => {
      const taskId = await this.requireId(number, tx);
      const where = { taskId, assigneeKey: "username" in person ? person.username.toLowerCase() : person.telegramId };
      const displayName = "displayName" in person ? person.displayName : undefined;
      await tx.taskAssignment.createMany({ data: { ...where, displayName }, skipDuplicates: true });
      if (displayName !== undefined) {
        await tx.taskAssignment.updateMany({ where, data: { displayName } });
      }
      return toTask(await tx.task.findUniqueOrThrow({ where: { id: taskId }, include: taskInclude }));
    });
  }

  async unassign(number: number, telegramId: string): Promise<Task> {
    return this.db.$transaction(async (tx) => {
      const taskId = await this.requireId(number, tx);
      await tx.taskAssignment.deleteMany({ where: { taskId, assigneeKey: telegramId.toLowerCase() } });
      return toTask(await tx.task.findUniqueOrThrow({ where: { id: taskId }, include: taskInclude }));
    });
  }

  async addComment(number: number, input: CreateTaskComment, sourceKey?: string): Promise<TaskComment> {
    const taskId = await this.requireId(number);
    const data = { ...input.author, taskId, text: input.text };
    if (sourceKey === undefined) return toComment(await this.db.taskComment.create({ data }));

    await this.db.taskComment.createMany({ data: { ...data, sourceKey }, skipDuplicates: true });
    return toComment(await this.db.taskComment.findUniqueOrThrow({ where: { sourceKey } }));
  }

  async listComments(number: number, { before, limit }: TaskPageQuery): Promise<TaskCommentPage> {
    const taskId = await this.requireId(number);
    const comments = await this.db.taskComment.findMany({
      where: { taskId, id: before === undefined ? undefined : { lt: before } },
      orderBy: { id: "desc" },
      take: limit + 1,
    });
    const items = comments.slice(0, limit).map(toComment);
    return { items, nextBefore: comments.length > limit ? comments[limit - 1].id : null };
  }

  private async requireId(number: number, db: Prisma.TransactionClient = this.db): Promise<string> {
    const task = await db.task.findUnique({ where: { number }, select: { id: true } });
    if (!task) throw new NotFoundException(`Task #${number} not found`);
    return task.id;
  }
}
