import { Injectable, NotFoundException } from "@nestjs/common";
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
  UpdateTask,
} from "@ordexa/contracts";
import { Prisma } from "@ordexa/database";
import { PrismaService } from "../prisma/prisma.service";

const taskInclude = {
  assignees: { orderBy: { telegramId: "asc" }, select: { telegramId: true, displayName: true } },
} satisfies Prisma.TaskInclude;

function toTask(row: Prisma.TaskGetPayload<{ include: typeof taskInclude }>): Task {
  const { id, number, title, description, status, assignees, createdAt, updatedAt } = row;
  return { id, number, title, description, status, assignees, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() };
}

function toComment(row: Prisma.TaskCommentGetPayload<object>): TaskComment {
  const { id, text, telegramId, displayName, createdAt } = row;
  return { id, text, author: { telegramId, displayName }, createdAt: createdAt.toISOString() };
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

  async list({ status, before, limit }: TaskListQuery): Promise<TaskPage> {
    const tasks = await this.db.task.findMany({
      where: { status, number: before === undefined ? undefined : { lt: before } },
      orderBy: { number: "desc" },
      take: limit + 1,
      include: taskInclude,
    });
    const items = tasks.slice(0, limit).map(toTask);
    return { items, nextBefore: tasks.length > limit ? tasks[limit - 1].number : null };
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

  async assign(number: number, person: TaskPersonInput): Promise<Task> {
    return this.db.$transaction(async (tx) => {
      const taskId = await this.requireId(number, tx);
      const where = { taskId, telegramId: person.telegramId };
      await tx.taskAssignment.createMany({ data: { ...where, displayName: person.displayName }, skipDuplicates: true });
      if (person.displayName !== undefined) {
        await tx.taskAssignment.updateMany({ where, data: { displayName: person.displayName } });
      }
      return toTask(await tx.task.findUniqueOrThrow({ where: { id: taskId }, include: taskInclude }));
    });
  }

  async unassign(number: number, telegramId: string): Promise<Task> {
    return this.db.$transaction(async (tx) => {
      const taskId = await this.requireId(number, tx);
      await tx.taskAssignment.deleteMany({ where: { taskId, telegramId } });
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
