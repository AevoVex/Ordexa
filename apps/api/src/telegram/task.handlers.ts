import { ConflictException, NotFoundException } from "@nestjs/common";
import {
  createTaskCommentSchema,
  taskNumberSchema,
  taskStatusSchema,
  telegramIdSchema,
  usernameSchema,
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
import { numberedLines, parseTaskMessage, parseTaskReply, taskMessagePositions, TaskCommandError } from "./task-parser";
import { displayDate, handleDailyPlan, saveJournalMessage, shiftDay, showShiftReports } from "./daily-plan";
import type { LlmService } from "../llm/llm.service";
import { extractTasks } from "../llm/structure";
import { event, errorFields } from "../observability/events";

const STATUS_ACTION = /^ordexa:status:([1-9]\d*):([A-Z_]+)$/;
const STATUS_LABELS: Record<TaskStatus, string> = {
  BACKLOG: "📥 Бэклог",
  TODO: "⚪ К выполнению",
  IN_PROGRESS: "🟡 В работе",
  BLOCKED: "⛔ Заблокирована",
  REVIEW: "🔎 На проверке",
  DONE: "✅ Готово",
  CANCELLED: "❌ Отменена",
};
const NEW_TASK_COMMAND = /^\/newtask(?:@([\w]+))?(?:\s+|$)/i;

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

function assignmentTarget(raw: string, reply: Message | undefined, usage: string): TaskPersonInput | { username: string } {
  if (raw.startsWith("@")) return { username: read(usernameSchema, raw, usage) };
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

async function showTasks(ctx: Context, message: Message, tasks: TasksService, command: string, args: string) {
  const [first, rest] = argumentsFor(args);
  const paged = /^\+(\d+)(?:~(\d+))?$/.exec(first);
  const legacy = !paged && /^\d+$/.test(first);
  const usage = `Для продолжения скопируйте команду /${command} из строки «Ещё».`;
  const after = paged ? readNumber(paged[1], usage) : undefined;
  const upperBound = legacy ? first : paged?.[2];
  const before = upperBound ? readNumber(upperBound, usage) : undefined;
  const listName = (paged || legacy ? rest : args.trim()) || undefined;
  const today = command === "today" ? shiftDay.format(message.date * 1000) : undefined;
  const rows = await tasks.forumPage(message.chat.id, { after, before, listName, today, backlog: command === "backlog" });
  event("tasks.list", { view: command, count: Math.min(rows.length, 10), hasMore: rows.length > 10 });
  const lines: string[] = [];
  let previous: string | null | undefined;
  for (const task of rows.slice(0, 10)) {
    if (task.planDate !== previous) {
      if (lines.length) lines.push("");
      lines.push(task.planDate ? `📅 ${displayDate(task.planDate)}` : "Без даты плана");
      previous = task.planDate;
    }
    lines.push(`${STATUS_LABELS[task.status]} · ${task.planItem ? task.planItem + ". " : ""}${task.title} (#${task.number})`);
  }
  if (rows.length > 10) lines.push(`Ещё: /${command} +${rows[9].number}${before ? "~" + before : ""}${listName ? " " + listName : ""}`);
  await forumReply(ctx, lines.join("\n") || (today ? `На ${displayDate(today)} открытых задач нет.` : "Задач нет."));
}

function taskText(task: Task): string {
  const names = task.assignees.slice(0, 5).map((assignee) =>
    preview("username" in assignee ? assignee.username : assignee.displayName ?? assignee.telegramId, 80),
  );
  if (task.assignees.length > names.length) names.push(`и ещё ${task.assignees.length - names.length}`);
  return [
    taskLine(task),
    task.listName && `Список: ${task.listName}`,
    `Исполнители: ${names.length ? names.join(", ") : "не назначены"}`,
    task.description && preview(task.description, 1000),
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
  const options = {
    reply_markup: statusKeyboard(task.number),
    reply_parameters: replyTo === undefined ? undefined : { message_id: replyTo },
  };
  if (task.photoFileId) return ctx.replyWithPhoto(task.photoFileId, { ...options, caption: preview(taskText(task), 1023) });
  return forumReply(ctx, taskText(task), options);
}

async function createMessageTasks(ctx: Context, message: Message, tasks: TasksService, text: string, status: TaskStatus,
  llm?: LlmService, defaultJournal = false) {
  const photo = message.photo?.at(-1)?.file_id;
  let items;
  if (llm?.enabled && /[\p{L}\p{N}]/u.test(text) && !/^(?:список\s*:|[^\n]+:\s*\n|\s*(?:\d+[.)]|[-*•])\s)/imu.test(text)) {
    const saved = await tasks.previousIntake(messageSource(message), `${message.chat.id}:${forumTopicId(message)}`, message.message_id);
    if (saved) {
      event("intake.replayed", { count: saved.length });
      for (const task of saved) await taskReply(ctx, task, message.message_id);
      return;
    }
    const result = await llm.classify(text, status === "TODO");
    if (result?.kind === "journal" && result.tasks.length === 0 && status !== "TODO") {
      event("intake.classified", { parser: "llm", kind: "journal" });
      await saveJournalMessage(tasks, message, text);
      return;
    }
    if (result) items = extractTasks(text, result, status);
  }
  if (!items && defaultJournal) {
    event("intake.classified", { parser: "local", kind: "journal" });
    await saveJournalMessage(tasks, message, text);
    return;
  }
  const parser = items ? "llm" : "local";
  items ??= parseTaskMessage(text, status, Boolean(photo));
  event("intake.classified", { parser, kind: "tasks", count: items.length });
  const saved = await tasks.createFromMessage(items, messageSource(message), photo);
  event("tasks.saved", { numbers: saved.map(task => task.number).join(","), status });
  for (const task of saved) {
    await taskReply(ctx, task, message.message_id);
  }
}

export function registerTaskHandlers(forum: Composer<Context>, tasks: TasksService, inboxTopicId?: number, llm?: LlmService): void {
  const handlers = forum.errorBoundary(async ({ ctx, error }) => {
    const text = error instanceof TaskCommandError || error instanceof ConflictException ? error.message
      : error instanceof NotFoundException ? "Задача с таким номером не найдена."
      : undefined;
    if (!text) throw error;
    event("telegram.action.rejected", { reason: error instanceof Error ? error.name : "invalid_request" }, "warn");

    if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text, show_alert: true });
    else await forumReply(ctx, text);
  });
  const messages = handlers.on("message");

  messages.command("reports", ctx => showShiftReports(ctx, ctx.message, tasks, ctx.match));

  messages.command("newtask", async (ctx) => {
    await createMessageTasks(ctx, ctx.message, tasks, ctx.match, "TODO", llm);
  });

  messages.command("task", async (ctx) => {
    await taskReply(ctx, await tasks.get(readNumber(ctx.match.trim(), "/task <номер>")));
  });

  for (const command of ["tasks", "backlog", "today"]) {
    messages.command(command, ctx => showTasks(ctx, ctx.message, tasks, command, ctx.match));
  }

  messages.command("clear_backlog", async ctx => {
    if (ctx.message.sender_chat?.id !== ctx.chat.id) {
      if (ctx.message.sender_chat || !ctx.from || ctx.from.is_bot) throw new TaskCommandError("Команда доступна администраторам чата.");
      const admins = await ctx.api.getChatAdministrators(ctx.chat.id).catch((error: unknown) => {
        event("telegram.admin_check.failed", errorFields(error), "warn");
        throw new TaskCommandError("Не удалось проверить права администратора. Повторите команду позже.");
      });
      if (!admins.some(admin => admin.user.id === ctx.from.id)) throw new TaskCommandError("Команда доступна администраторам чата.");
    }
    const count = await tasks.clearBacklog(ctx.chat.id, ctx.match.trim() || undefined);
    event("backlog.cleared", { count });
    await forumReply(ctx, count ? `Бэклог очищен. Отменено задач: ${count}.` : "Бэклог пуст.");
  });

  messages.command("edit", async (ctx) => {
    const [number, title] = argumentsFor(ctx.match);
    const usage = "/edit <номер> <новое название до 160 символов>";
    const input = read(updateTaskSchema, { title }, usage);
    const updated = await tasks.update(readNumber(number, usage), input);
    event("task.edited", { number: updated.number });
    await taskReply(ctx, updated);
  });

  messages.command("assign", async (ctx) => {
    const [number, raw] = argumentsFor(ctx.match);
    const usage = "/assign <номер> <@username или Telegram ID> или /assign <номер> в ответ на сообщение исполнителя";
    const target = assignmentTarget(raw, ctx.message.reply_to_message, usage);
    const updated = await tasks.assign(readNumber(number, usage), target);
    event("task.assigned", { number: updated.number, assignees: updated.assignees.length });
    await taskReply(ctx, updated);
  });

  messages.command("unassign", async (ctx) => {
    const [number, raw] = argumentsFor(ctx.match);
    const usage = "/unassign <номер> <@username или Telegram ID> или /unassign <номер> в ответ на сообщение исполнителя";
    const target = assignmentTarget(raw, ctx.message.reply_to_message, usage);
    const updated = await tasks.unassign(readNumber(number, usage), "username" in target ? target.username : target.telegramId);
    event("task.unassigned", { number: updated.number, assignees: updated.assignees.length });
    await taskReply(ctx, updated);
  });

  messages.command("comment", async (ctx) => {
    const [number, text] = argumentsFor(ctx.match);
    const usage = "/comment <номер> <текст комментария>";
    if (!ctx.from || ctx.from.is_bot || ctx.message.sender_chat) {
      throw new TaskCommandError("Отправьте комментарий от своего имени.");
    }
    const input = read(createTaskCommentSchema, { text, author: person(ctx.from) }, usage);
    await tasks.addComment(readNumber(number, usage), input, messageSource(ctx.message));
    event("task.comment.saved", { number: Number(number) });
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
    for (const report of page.items) {
      if (report.photoFileId) await ctx.replyWithPhoto(report.photoFileId, {
        caption: `#${number} · ${report.author.displayName ?? report.author.telegramId}\n${preview(report.text, 350)}`,
      });
    }
  });

  handlers.callbackQuery(/^ordexa:plan:\d+:(\d+)$/, async ctx => {
    const task = await tasks.get(readNumber(ctx.match[1], "Пункт не найден."));
    await ctx.answerCallbackQuery();
    await taskReply(ctx, task);
  });

  handlers.callbackQuery(STATUS_ACTION, async (ctx) => {
    const message = ctx.callbackQuery.message;
    const usage = "Откройте свежую карточку через /task <номер>.";
    if (!message || message.date === 0 || (!message.text && !message.photo)) throw new TaskCommandError(usage);

    const number = readNumber(ctx.match[1], usage);
    const status = read(taskStatusSchema, ctx.match[2], usage);
    const task = await tasks.update(number, { status });
    event("task.status.saved", { number, status: task.status });
    await ctx.answerCallbackQuery({ text: STATUS_LABELS[task.status] });
    const text = taskText(task);
    if (message.photo) {
      const caption = preview(text, 1023);
      if (message.caption !== caption) await ctx.editMessageCaption({ caption, reply_markup: statusKeyboard(task.number) });
    } else if (message.text !== text) {
      await ctx.editMessageText(text, { reply_markup: statusKeyboard(task.number) });
    }
  });

  messages.on([":text", ":photo"], async (ctx) => {
    const message = ctx.message;
    const text = (message.text ?? message.caption ?? "").trim();
    if (message.from?.is_bot) return;
    if (message.text && /^(?:текущие\s+задачи|задачи\s+на\s+сегодня)[?!.]?$/iu.test(text)) {
      await showTasks(ctx, message, tasks, "today", "");
      return;
    }
    const command = NEW_TASK_COMMAND.exec(text);
    if (message.photo && command && (!command[1] || command[1].toLowerCase() === ctx.me.username?.toLowerCase())) {
      await createMessageTasks(ctx, message, tasks, text.slice(command[0].length), "TODO", llm);
      return;
    }
    if (text.startsWith("/")) return;
    const daily = await handleDailyPlan(ctx, message, tasks, text, inboxTopicId);
    if (daily === true) return;
    const reply = message.reply_to_message;
    if (reply) {
      const button = reply.from?.id === ctx.me.id && reply.reply_markup?.inline_keyboard.flat()
        .find(button => "callback_data" in button && STATUS_ACTION.test(button.callback_data));
      const numbers = button && "callback_data" in button
        ? [readNumber(button.callback_data.split(":")[2], "Откройте свежую карточку задачи.")]
        : await tasks.findMessageTasks(messageSource(reply));
      if (numbers.length > 1) {
        const entries = numberedLines(text);
        if (!entries.length) {
          await forumReply(ctx, "В сообщении несколько задач. Ответьте по номерам (например, «2. Готово») или на карточку нужной задачи.");
          return;
        }
        if (!message.from || message.sender_chat) throw new TaskCommandError("Отправьте отчёт от своего имени.");
        const originalText = (reply.text ?? reply.caption ?? "").trim().replace(NEW_TASK_COMMAND, "");
        const positions = taskMessagePositions(originalText, numbers.length);
        const byPosition = new Map(positions.map((position, index) => [position, numbers[index]]));
        const updates = entries.map(entry => {
          const number = byPosition.get(entry.position);
          if (number === undefined) throw new TaskCommandError(`В сообщении нет пункта ${entry.position}. Проверьте номер и отправьте ответ ещё раз.`);
          return { ...entry, number, changes: parseTaskReply(entry.text) };
        });
        const photo = message.photo?.at(-1)?.file_id;
        await tasks.recordMessageReplies(updates, person(message.from), messageSource(message), photo);
        event("task.replies.saved", { count: updates.length, photo: Boolean(photo) });
        await forumReply(ctx, `Ответы сохранены. Пункты: ${entries.map(entry => entry.position).join(", ")}.`);
        return;
      }
      if (numbers.length) {
        if (!message.from || message.sender_chat) throw new TaskCommandError("Отправьте отчёт от своего имени.");
        const photo = message.photo?.at(-1)?.file_id;
        const input = read(createTaskCommentSchema, { text: text || "Фотоотчёт", author: person(message.from) }, "Проверьте текст отчёта.");
        const changes = parseTaskReply(text);
        const status = changes.status ?? (llm?.enabled && text && !changes.listName ? await llm.replyStatus(text) : undefined);
        const task = await tasks.recordReply(numbers[0], input, messageSource(message), { ...changes, status }, photo);
        event("task.reply.saved", { number: task.number, status: task.status, photo: Boolean(photo) });
        await taskReply(ctx, task, message.message_id);
        return;
      }
    }
    if (forumTopicId(message) === inboxTopicId) await createMessageTasks(ctx, message, tasks, text, "BACKLOG", llm, daily === "journal");
    else event("intake.skipped", { reason: "outside_inbox" });
  });
}
