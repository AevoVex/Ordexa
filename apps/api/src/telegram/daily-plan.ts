import { type Context, InlineKeyboard } from "grammy";
import type { Message } from "grammy/types";
import type { TasksService } from "../tasks/tasks.service";
import { forumReply, forumTopicId } from "./forum-reply";
import { numberedLines, parseTaskMessage, parseTaskReply, planDate, TaskCommandError } from "./task-parser";
import { event } from "../observability/events";

export const shiftDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit" });
export const displayDate = (iso: string) => iso.split("-").reverse().join(".");
const scopeOf = (msg: Message) => `${msg.chat.id}:${forumTopicId(msg)}`;
const datedHeader = /^задачи\s+на\s+([\d.]+)\s*:?\s*$/iu;

export async function handleDailyPlan(ctx: Context, msg: Message, tasks: TasksService, text: string, inbox?: number) {
  const scope = scopeOf(msg);
  const day = shiftDay.format(msg.date * 1000);
  const source = `telegram:${msg.chat.id}:${msg.message_id}`;
  const photo = msg.photo?.at(-1)?.file_id;
  const reply = msg.reply_to_message?.forum_topic_created ? undefined : msg.reply_to_message;
  const [first, ...rest] = text.split("\n");
  const header = datedHeader.exec(first.trim());
  const summaryButton = reply?.from?.id === ctx.me.id && reply.reply_markup?.inline_keyboard[0]?.[0];
  const summary = summaryButton && "callback_data" in summaryButton && /^ordexa:plan:(\d+):\d+$/u.exec(summaryButton.callback_data);
  const original = reply && await tasks.sourcePlan(scope, summary ? Number(summary[1]) : reply.message_id);
  if (!original && (reply || forumTopicId(msg) !== inbox)) return false;
  const recent = header || original ? null : await tasks.recentPlan(scope, msg.message_id);
  if (!header && !original && (!recent?.planDate || (recent.planDate < day && recent.planPostedDay !== day))) return false;
  const entries = numberedLines(header ? rest.join("\n") : text);
  if (original?.planDate && entries.length) {
    if (!msg.from || msg.sender_chat) throw new TaskCommandError("Отправьте отчёт от своего имени.");
    await tasks.recordPlanReplies(scope, original.planDate, entries.map(entry => ({ ...entry, changes: parseTaskReply(entry.text) })),
      { telegramId: String(msg.from.id), displayName: [msg.from.first_name, msg.from.last_name].filter(Boolean).join(" ") }, source, photo);
    event("plan.replies.saved", { day: original.planDate, count: entries.length });
    await forumReply(ctx, `План на ${displayDate(original.planDate)} обновлён. Пункты: ${entries.map(entry => entry.position).join(", ")}.`);
    return true;
  }
  if (reply) {
    if (summary) throw new TaskCommandError("Ответьте по номерам, например «2. Готово», или откройте карточку пункта.");
    return false;
  }
  const continuation = recent && entries.length && recent.planPostedDay === day &&
    (recent.planMessage === msg.message_id || (entries[0].position === (recent.planItem ?? 0) + 1 &&
      !(await tasks.hasShiftReportBetween(scope, recent.planMessage!, msg.message_id))));
  if (header || continuation) {
    const date = header ? planDate(header[1]) : recent!.planDate!;
    const listName = `Задачи на ${displayDate(date)}`;
    const items = entries.filter(entry => !/^пока\s+вс[её](?:$|[\s,.!])/iu.test(entry.text)).map(entry => {
      const [item] = parseTaskMessage(entry.text, "TODO", Boolean(photo));
      return { ...item, input: { ...item.input, listName }, position: entry.position };
    });
    if (!items.length) throw new TaskCommandError("Добавьте к дате пронумерованные пункты плана.");
    const created = await tasks.createFromMessage(items, source, photo, { scope, date, messageId: msg.message_id, postedDay: day });
    event("plan.saved", { day: date, count: created.length, continuation: !header });
    for (let start = 0; start < created.length; start += 30) {
      const keyboard = new InlineKeyboard();
      const lines = created.slice(start, start + 30).map((task, i) => {
        const pos = items[start + i].position;
        if (i && i % 5 === 0) keyboard.row();
        keyboard.text(String(pos), `ordexa:plan:${msg.message_id}:${task.number}`);
        return `${pos}. ${task.title.slice(0, 60)} · #${task.number}`;
      });
      await forumReply(ctx, `${listName}\n${lines.join("\n")}\nОткрыть пункт ↓`, { reply_parameters: { message_id: msg.message_id }, reply_markup: keyboard });
    }
    return true;
  }
  if (/^список\s*:/iu.test(text) || /^[^\n]+:\s*\n/u.test(text)) return false;
  if (!photo && !/[\p{L}\p{N}]/u.test(text)) return true;
  return "journal" as const;
}

export async function saveJournalMessage(tasks: TasksService, msg: Message, text: string) {
  await tasks.saveShiftReport({ scope: scopeOf(msg), day: shiftDay.format(msg.date * 1000), messageId: msg.message_id, author: msg.sender_chat?.title ??
    [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" "), telegramId: msg.from && String(msg.from.id),
    text, photoFileId: msg.photo?.at(-1)?.file_id, albumId: msg.media_group_id });
  event("journal.saved", { day: shiftDay.format(msg.date * 1000), photo: Boolean(msg.photo) });
}

export async function showShiftReports(ctx: Context, msg: Message, tasks: TasksService, args: string) {
  const [rawDate, cursor, ...extra] = args.trim().split(/\s+/);
  if (extra.length || (cursor && !/^[1-9]\d{0,8}$/u.test(cursor))) throw new TaskCommandError("/reports [ДД.ММ.ГГГГ] [после номера сообщения]");
  const day = rawDate ? planDate(rawDate) : shiftDay.format(msg.date * 1000);
  const reports = await tasks.shiftReports(scopeOf(msg), day, Number(cursor || 0));
  if (!reports.length) await forumReply(ctx, `За ${displayDate(day)} записей нет.`);
  for (const report of reports.slice(0, 10)) {
    const body = [report.author, report.text].filter(Boolean).join("\n");
    if (report.photoFileId) {
      await ctx.replyWithPhoto(report.photoFileId, { caption: body.length <= 1024 ? body : report.author });
      if (body.length > 1024) await forumReply(ctx, report.text);
    } else {
      if (body.length > 4096) await forumReply(ctx, report.author);
      await forumReply(ctx, body.length > 4096 ? report.text : body);
    }
  }
  if (reports.length > 10) await forumReply(ctx, `Ещё: /reports ${displayDate(day)} ${reports[9].messageId}`);
}
