import type { MiddlewareFn } from "grammy";
import type { ForumContextService } from "../reporting/forum-context.service";
import { forumTopicId } from "./forum-reply";

export function trackForumContext(chatId: number, context: ForumContextService): MiddlewareFn {
  return async (ctx, next) => {
    const message = ctx.message;
    if (message?.chat.id !== chatId || message.chat.type !== "supergroup" || !message.chat.is_forum ||
      message.is_automatic_forward || (message.from?.is_bot && !message.sender_chat)) return next();

    const text = (message.text ?? message.caption ?? "").trim();
    const photoFileId = message.photo?.at(-1)?.file_id;
    const command = /^\/comment(?:@(\w+))?\s+([1-9]\d*)\s+([\s\S]+)$/iu.exec(text);
    const taskNumber = command && Number(command[2]);
    if (text.startsWith("/") && (!command || (command[1] && command[1].toLowerCase() !== ctx.me.username?.toLowerCase()) ||
      !taskNumber || taskNumber > 2_147_483_647)) return next();
    if (!text && !photoFileId) return next();

    await context.capture({
      chatId: String(chatId), topicId: forumTopicId(message), messageId: message.message_id,
      sentAt: new Date(message.date * 1000),
      data: {
        text: command?.[3] ?? text,
        telegramId: message.from && !message.sender_chat ? String(message.from.id) : undefined,
        senderChatId: message.sender_chat && String(message.sender_chat.id),
        author: message.sender_chat?.title ?? [message.from?.first_name, message.from?.last_name].filter(Boolean).join(" "),
        replyTo: message.reply_to_message?.message_id,
        photoFileId,
        albumId: message.media_group_id,
        taskNumber: taskNumber || undefined,
      },
    });
    return next();
  };
}
