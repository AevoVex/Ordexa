import { type Bot, InlineKeyboard } from "grammy";
import type { TasksService } from "../tasks/tasks.service";
import { forumReply, forumTopicId } from "./forum-reply";
import { registerTaskHandlers } from "./task.handlers";

const FORUM_INFO = "ordexa:forum-info";

export function registerForumHandlers(bot: Bot, tasks: TasksService, chatId: number, inboxTopicId?: number): void {
  const forum = bot.filter((ctx) =>
    ctx.chat?.type === "supergroup" && ctx.chat.id === chatId && ctx.chat.is_forum === true,
  );

  forum.on("message").command("ordexa", async (ctx) => {
    await forumReply(ctx, "Ordexa подключён к форуму. /newtask создаёт задачу, /tasks показывает список, /backlog открывает бэклог.", {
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

  registerTaskHandlers(forum, tasks, inboxTopicId);

  forum.on("callback_query:data", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "Кнопка устарела. Отправьте /ordexa ещё раз." });
  });
}
