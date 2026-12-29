import type { Context } from "grammy";
import type { Message } from "grammy/types";

export const GENERAL_TOPIC_ID = 1;

export function forumTopicId(message: Pick<Message, "date" | "is_topic_message" | "message_thread_id"> | undefined): number {
  return (message?.is_topic_message ? message.message_thread_id : undefined) ?? GENERAL_TOPIC_ID;
}

export function forumReply(ctx: Context, text: string, options?: Parameters<Context["reply"]>[1]) {
  const topicId = forumTopicId(ctx.msg);
  return ctx.reply(text, {
    ...options,
    message_thread_id: topicId === GENERAL_TOPIC_ID ? undefined : topicId,
  });
}
