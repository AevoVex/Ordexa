import type { Context, MiddlewareFn } from "grammy";
import { event, withLogContext } from "../observability/events";
import { forumTopicId } from "./forum-reply";

export function updateFields(ctx: Context) {
  const command = ctx.message?.entities?.[0]?.type === "bot_command"
    ? /^\/([a-z0-9_]{1,32})(?:@\w+)?(?:\s|$)/i.exec(ctx.message.text ?? "")?.[1] : undefined;
  return { updateId: ctx.update.update_id, chatId: ctx.chat?.id, topicId: ctx.msg ? forumTopicId(ctx.msg) : undefined,
    messageId: ctx.msg?.message_id, kind: ctx.callbackQuery ? "callback" : ctx.message?.photo ? "photo" : "message", command };
}

export function traceUpdates(chatId: number): MiddlewareFn {
  return (ctx, next) => {
    if (ctx.chat?.id !== chatId) return next();
    return withLogContext(updateFields(ctx), async () => {
      const start = Date.now();
      event("telegram.update.received");
      await next();
      event("telegram.update.finished", { durationMs: Date.now() - start });
    });
  };
}
