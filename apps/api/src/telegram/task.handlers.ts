import { NotFoundException } from "@nestjs/common";
import {
  createTaskCommentSchema,
  createTaskSchema,
  taskNumberSchema,
  taskStatusSchema,
  telegramIdSchema,
  updateTaskSchema,
  type Task,
  type TaskPersonInput,
  type TaskStatus,
} from "@ordexa/contracts";
import { type Composer, type Context, InlineKeyboard } from "grammy";
import type { Message, User } from "grammy/types";
import type { z } from "zod";
import type { TasksService } from "../tasks/tasks.service";
import { forumReply, forumTopicId } from "./forum-reply";

const STATUS_ACTION = /^ordexa:status:([1-9]\d*):([A-Z_]+)$/;
const STATUS_LABELS: Record<TaskStatus, string> = {
  BACKLOG: "Бэклог",
  TODO: "К выполнению",
  IN_PROGRESS: "В работе",
  BLOCKED: "Заблокирована",
  REVIEW: "На проверке",
  DONE: "Готово",
  CANCELLED: "Отменена",
};

class TaskCommandError extends Error {}

function read<T>(schema: z.ZodType<T>, value: unknown, usage: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new TaskCommandError(usage);
  return result.data;
}

function readNumber(value: string, usage: string): number {
  return read(taskNumberSchema, /^[1-9]\d*$/.test(value) ? Number(value) : undefined, usage);
}

function argumentsFor(text: string): [string, string] {
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return [match?.[1] ?? "", match?.[2] ?? ""];
}

function person(user: User): TaskPersonInput {
  return { telegramId: String(user.id), displayName: [user.first_name, user.last_name].filter(Boolean).join(" ") };
}

function assignmentTarget(raw: string, reply: Message | undefined, usage: string): TaskPersonInput {
  if (raw) return { telegramId: read(telegramIdSchema, raw, usage) };
  if (reply?.from && !reply.from.is_bot && !reply.sender_chat) return person(reply.from);
  throw new TaskCommandError(usage);
}

function messageSource(message: Message): string {
  return `telegram:${message.chat.id}:${message.message_id}`;
}

function preview(value: string, limit: number): string {
  const characters = Array.from(value);
  return characters.length <= limit ? value : `${characters.slice(0, limit).join("")}…`;
}

function taskLine(task: Task): string {
  return `#${task.number} ${task.title} · ${STATUS_LABELS[task.status]}`;
}

function taskText(task: Task): string {
  const names = task.assignees.slice(0, 5).map((assignee) =>
    preview(assignee.displayName ?? assignee.telegramId, 80),
  );
  if (task.assignees.length > names.length) names.push(`и ещё ${task.assignees.length - names.length}`);
  return [
    taskLine(task),
    task.description && preview(task.description, 1000),
    `Исполнители: ${names.length ? names.join(", ") : "не назначены"}`,
  ].filter(Boolean).join("\n");
}

function statusKeyboard(number: number): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  for (const [index, status] of taskStatusSchema.options.entries()) {
    if (index && index % 2 === 0) keyboard.row();
    keyboard.text(STATUS_LABELS[status], `ordexa:status:${number}:${status}`);
  }
  return keyboard;
}

function taskReply(ctx: Context, task: Task, replyTo?: number) {
  return forumReply(ctx, taskText(task), {
    reply_markup: statusKeyboard(task.number),
    reply_parameters: replyTo === undefined ? undefined : { message_id: replyTo },
  });
}

export function registerTaskHandlers(forum: Composer<Context>, tasks: TasksService, inboxTopicId?: number): void {
  const handlers = forum.errorBoundary(async ({ ctx, error }) => {
    const text = error instanceof TaskCommandError ? error.message
      : error instanceof NotFoundException ? "Задача с таким номером не найдена."
      : undefined;
    if (!text) throw error;

    if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text, show_alert: true });
    else await forumReply(ctx, text);
  });
  const messages = handlers.on("message");

  messages.command("newtask", async (ctx) => {
    const input = read(createTaskSchema, { title: ctx.match }, "/newtask <название до 160 символов>");
    await taskReply(ctx, await tasks.create(input, messageSource(ctx.message)), ctx.message.message_id);
  });

  messages.command("task", async (ctx) => {
    await taskReply(ctx, await tasks.get(readNumber(ctx.match.trim(), "/task <номер>")));
  });

  messages.command(["tasks", "backlog"], async (ctx) => {
    const command = ctx.message.text?.startsWith("/backlog") ? "backlog" : "tasks";
    const before = ctx.match.trim() ? readNumber(ctx.match.trim(), `/${command} [до_номера]`) : undefined;
    const page = await tasks.list({ status: command === "backlog" ? "BACKLOG" : undefined, before, limit: 10 });
    const lines = page.items.map(taskLine);
    if (page.nextBefore !== null) lines.push(`Ещё: /${command} ${page.nextBefore}`);
    await forumReply(ctx, lines.join("\n") || "Задач нет.");
  });

  messages.command("edit", async (ctx) => {
    const [number, title] = argumentsFor(ctx.match);
    const usage = "/edit <номер> <новое название до 160 символов>";
    const input = read(updateTaskSchema, { title }, usage);
    await taskReply(ctx, await tasks.update(readNumber(number, usage), input));
  });

  messages.command("assign", async (ctx) => {
    const [number, raw] = argumentsFor(ctx.match);
    const usage = "/assign <номер> <Telegram ID> или /assign <номер> в ответ на сообщение исполнителя";
    const target = assignmentTarget(raw, ctx.message.reply_to_message, usage);
    await taskReply(ctx, await tasks.assign(readNumber(number, usage), target));
  });

  messages.command("unassign", async (ctx) => {
    const [number, raw] = argumentsFor(ctx.match);
    const usage = "/unassign <номер> <Telegram ID> или /unassign <номер> в ответ на сообщение исполнителя";
    const target = assignmentTarget(raw, ctx.message.reply_to_message, usage);
    await taskReply(ctx, await tasks.unassign(readNumber(number, usage), target.telegramId));
  });

  messages.command("comment", async (ctx) => {
    const [number, text] = argumentsFor(ctx.match);
    const usage = "/comment <номер> <текст комментария>";
    if (!ctx.from || ctx.from.is_bot || ctx.message.sender_chat) {
      throw new TaskCommandError("Отправьте комментарий от своего имени.");
    }
    const input = read(createTaskCommentSchema, { text, author: person(ctx.from) }, usage);
    await tasks.addComment(readNumber(number, usage), input, messageSource(ctx.message));
    await forumReply(ctx, `Комментарий добавлен к задаче #${number}.`);
  });

  messages.command("comments", async (ctx) => {
    const [number, rawBefore] = argumentsFor(ctx.match);
    const usage = "/comments <номер> [до_ID_комментария]";
    const before = rawBefore ? readNumber(rawBefore, usage) : undefined;
    const page = await tasks.listComments(readNumber(number, usage), { before, limit: 5 });
    const lines = page.items.map(({ author, text }) =>
      `${preview(author.displayName ?? author.telegramId, 80)}: ${preview(text, 350)}`,
    );
    if (page.nextBefore !== null) lines.push(`Ещё: /comments ${number} ${page.nextBefore}`);
    await forumReply(ctx, lines.join("\n\n") || "Комментариев пока нет.");
  });

  handlers.callbackQuery(STATUS_ACTION, async (ctx) => {
    const message = ctx.callbackQuery.message;
    const usage = "Откройте свежую карточку через /task <номер>.";
    if (!message || message.date === 0 || !("text" in message)) throw new TaskCommandError(usage);

    const number = readNumber(ctx.match[1], usage);
    const status = read(taskStatusSchema, ctx.match[2], usage);
    const task = await tasks.update(number, { status });
    await ctx.answerCallbackQuery({ text: STATUS_LABELS[task.status] });
    const text = taskText(task);
    if (message.text !== text) {
      await ctx.editMessageText(text, { reply_markup: statusKeyboard(task.number) });
    }
  });

  messages.on(":text", async (ctx) => {
    const message = ctx.message;
    const text = message.text.trim();
    if (forumTopicId(message) !== inboxTopicId || message.from?.is_bot || !text || text.startsWith("/")) return;

    const title = Array.from(text.split("\n", 1)[0].trim()).slice(0, 80).join("");
    const input = read(createTaskSchema, {
      title,
      description: title === text ? undefined : text,
      status: "BACKLOG",
    }, "Сообщение слишком длинное для задачи.");
    const task = await tasks.create(input, messageSource(message));
    await taskReply(ctx, task, message.message_id);
  });
}
