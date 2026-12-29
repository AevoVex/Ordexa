import { z } from "zod";
import { GENERAL_TOPIC_ID } from "../telegram/forum-reply";
import type { ForumMessage } from "./forum-context";

const messageId = z.int32().refine(id => id !== 0);
const topicId = z.int32().positive();
const textPart = z.object({ text: z.string() });
const desktopMessage = z.object({
  id: messageId,
  reply_to_message_id: messageId.optional(),
  topic_id: topicId.optional(),
  message_thread_id: topicId.optional(),
});

const desktopForum = z.object({
  type: z.enum(["private_supergroup", "public_supergroup"]),
  id: z.int().positive(),
  messages: z.array(z.discriminatedUnion("type", [
    desktopMessage.extend({ type: z.literal("service"), action: z.string() }),
    desktopMessage.extend({
      type: z.literal("message"),
      date_unixtime: z.string().regex(/^\d+$/u).transform(Number).pipe(z.int().min(0).max(8_640_000_000_000)),
      from: z.string().optional(),
      from_id: z.string().optional(),
      text: z.union([z.string(), z.array(z.union([z.string(), textPart]))]).optional(),
      text_entities: z.array(textPart).optional(),
      rich_message: z.object({ blocks: z.array(z.object({ text: textPart.optional() })) }).optional(),
      photo: z.string().optional(),
      file: z.string().optional(),
      file_name: z.string().optional(),
      media_type: z.string().optional(),
      mime_type: z.string().optional(),
    }),
  ])),
});

function supergroupChatId(id: string) {
  return String(-1_000_000_000_000n - BigInt(id));
}

export function parseForumHistory(input: unknown) {
  const parsed = desktopForum.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Invalid Telegram Desktop forum export at ${issue.path.join(".") || "root"}: ${issue.message}`);
  }

  const chatId = supergroupChatId(String(parsed.data.id));
  const messages = parsed.data.messages;
  const byId = new Map(messages.map(message => [message.id, message]));
  if (byId.size !== messages.length) throw new Error("Telegram Desktop export contains duplicate message IDs");

  const topicByMessage = new Map<number, number | undefined>();
  const resolveTopic = (id: number) => {
    const visited = new Set<number>();
    let current = byId.get(id);
    let topic: number | undefined;
    while (current && !visited.has(current.id)) {
      if (topicByMessage.has(current.id)) {
        topic = topicByMessage.get(current.id);
        break;
      }
      visited.add(current.id);
      topic = current.message_thread_id ?? current.topic_id;
      if (topic !== undefined) break;
      if (current.type === "service" && current.action === "topic_created" && current.id > 0) {
        topic = current.id;
        break;
      }
      current = current.reply_to_message_id === undefined ? undefined : byId.get(current.reply_to_message_id);
    }
    for (const visitedId of visited) topicByMessage.set(visitedId, topic);
    return topic;
  };

  const rows: ForumMessage[] = [];
  let serviceMessages = 0;
  let emptyMessages = 0;
  let fallbackToGeneral = 0;
  let withMedia = 0;
  for (const message of messages) {
    if (message.type === "service") {
      serviceMessages++;
      continue;
    }
    const { id, from, from_id, reply_to_message_id, photo, file, file_name, media_type, mime_type } = message;
    const plainText = Array.isArray(message.text)
      ? message.text.map(part => typeof part === "string" ? part : part.text).join("")
      : message.text;
    const text = plainText?.trim() || message.text_entities?.map(part => part.text).join("").trim()
      || message.rich_message?.blocks.map(block => block.text?.text ?? "").join("\n").trim() || "";
    if (!text && !photo && !file) {
      emptyMessages++;
      continue;
    }

    const sender = /^(user|channel|chat)([1-9]\d*)$/u.exec(from_id ?? "");
    const senderChatId = sender?.[1] === "channel" ? supergroupChatId(sender[2])
      : sender?.[1] === "chat" ? `-${sender[2]}` : undefined;
    const topic = resolveTopic(id);
    if (topic === undefined) fallbackToGeneral++;
    const exportedMedia = photo || file ? { photo, file, fileName: file_name, mediaType: media_type, mimeType: mime_type } : undefined;
    if (exportedMedia) withMedia++;
    rows.push({
      chatId,
      topicId: topic ?? GENERAL_TOPIC_ID,
      messageId: id,
      sentAt: new Date(message.date_unixtime * 1000),
      data: {
        text,
        telegramId: sender?.[1] === "user" ? sender[2] : undefined,
        senderChatId,
        author: from ?? "",
        replyTo: reply_to_message_id,
        exportedMedia,
      },
    });
  }

  return {
    rows,
    summary: { chatId, exportEntries: messages.length, ready: rows.length, serviceMessages, emptyMessages, fallbackToGeneral, withMedia },
  };
}
