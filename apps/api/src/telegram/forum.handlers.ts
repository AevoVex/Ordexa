import { type Bot, InlineKeyboard } from "grammy";
import type { TasksService } from "../tasks/tasks.service";
import { forumReply, forumTopicId } from "./forum-reply";
import { registerTaskHandlers } from "./task.handlers";
import type { LlmService } from "../llm/llm.service";

const FORUM_INFO = "ordexa:forum-info";

export function registerForumHandlers(bot: Bot, tasks: TasksService, chatId: number, inboxTopicId?: number, llm?: LlmService): void {
  const forum = bot.filter((ctx) =>
    ctx.chat?.type === "supergroup" && ctx.chat.id === chatId && ctx.chat.is_forum === true,
  );

  forum.on("message").command("ordexa", async (ctx) => {
    await forumReply(ctx, "/today — что осталось на сегодня\n/tasks — задачи по дням\n/newtask — создать задачу\n/backlog — открыть бэклог\n/clear_backlog [список] — отменить задачи бэклога (для администраторов)\n/report — отчёт за день\n/report_week — за неделю\n/report_month — за месяц\n/report_all — за всё время", {
      reply_markup: new InlineKeyboard().text("ID форума и темы", FORUM_INFO),
    });
  });

  forum.callbackQuery(FORUM_INFO, async (ctx) => {
    const message = ctx.callbackQuery.message;
    if (!message || message.date === 0) {
      await ctx.answerCallbackQuery({ text: "Отправьте /ordexa ещё раз." });
      return;
    }

    await ctx.answerCallbackQuery({
      text: `Форум: ${chatId}\nТема: ${forumTopicId(message)}`,
      show_alert: true,
    });
  });

  registerTaskHandlers(forum, tasks, inboxTopicId, llm);

  forum.on("callback_query:data", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "Кнопка устарела. Отправьте /ordexa ещё раз." });
  });
}
