import { type Bot, type Context, InlineKeyboard } from "grammy";
import type { TasksService } from "../tasks/tasks.service";
import { forumReply, forumTopicId } from "./forum-reply";
import { botHelp, isBotGreeting } from "./help";
import { registerTaskHandlers } from "./task.handlers";
import type { LlmService } from "../llm/llm.service";

const FORUM_INFO = "ordexa:forum-info";
const helpCommands = ["help", "start", "ordexa"];

export function registerForumHandlers(bot: Bot, tasks: TasksService, chatId: number, inboxTopicId?: number, llm?: LlmService): void {
  const forum = bot.filter((ctx) =>
    ctx.chat?.type === "supergroup" && ctx.chat.id === chatId && ctx.chat.is_forum === true,
  );

  async function sendForumHelp(ctx: Context) {
    await forumReply(ctx, botHelp, {
      parse_mode: "HTML",
      reply_markup: new InlineKeyboard().text("ID форума и темы", FORUM_INFO),
    });
  }
  const forumMessages = forum.on("message");
  forumMessages.command(helpCommands, sendForumHelp);
  forumMessages.on(":new_chat_members")
    .filter(ctx => ctx.message.new_chat_members.some(member => member.id === ctx.me.id), sendForumHelp);
  forumMessages.on(":text").filter(isBotGreeting, sendForumHelp);

  const privateMessages = bot.chatType("private").on("message");
  async function sendPrivateHelp(ctx: Context) {
    await ctx.reply(botHelp, { parse_mode: "HTML" });
  }
  privateMessages.command(helpCommands, sendPrivateHelp);
  privateMessages.on(":text").filter(isBotGreeting, sendPrivateHelp);

  forum.callbackQuery(FORUM_INFO, async (ctx) => {
    const message = ctx.callbackQuery.message;
    if (!message || message.date === 0) {
      await ctx.answerCallbackQuery({ text: "Отправьте /help ещё раз." });
      return;
    }

    await ctx.answerCallbackQuery({
      text: `Форум: ${chatId}\nТема: ${forumTopicId(message)}`,
      show_alert: true,
    });
  });

  registerTaskHandlers(forum, tasks, inboxTopicId, llm);

  forum.on("callback_query:data", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "Кнопка устарела. Отправьте /help ещё раз." });
  });
}
