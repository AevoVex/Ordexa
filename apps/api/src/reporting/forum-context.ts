import { z } from "zod";

export const forumMessageData = z.object({
  text: z.string(),
  telegramId: z.string().optional(),
  senderChatId: z.string().optional(),
  author: z.string(),
  replyTo: z.int().optional(),
  photoFileId: z.string().optional(),
  albumId: z.string().optional(),
  taskNumber: z.int32().positive().optional(),
  exportedMedia: z.object({
    photo: z.string().optional(),
    file: z.string().optional(),
    fileName: z.string().optional(),
    mediaType: z.string().optional(),
    mimeType: z.string().optional(),
  }).optional(),
});

export type ForumMessage = {
  chatId: string;
  topicId: number;
  messageId: number;
  sentAt: Date;
  data: z.infer<typeof forumMessageData>;
};

export function forumMessageForStorage(message: ForumMessage, now = new Date()) {
  return { ...message, analyzeAfter: /[\p{L}\p{N}]/u.test(message.data.text) ? now : null };
}

const forumFactSchema = z.strictObject({
  kind: z.enum(["result", "blocker", "next", "observation"]),
  excerpt: z.string().min(1).max(240),
});

export const forumExtractionSchema = z.strictObject({
  messages: z.array(z.strictObject({ id: z.int(), facts: z.array(forumFactSchema).max(3) })),
});

export const forumAnalysisSchema = z.object({ version: z.literal(1), facts: z.array(forumFactSchema).max(3) });
export type ForumContextFact = z.infer<typeof forumFactSchema>;

export type ReportContextMessage = {
  day: string;
  sentAt?: string;
  sourceKey: string;
  topicId: number;
  messageId: number;
  replyTo?: number;
  taskNumber?: number;
  text: string;
  facts?: ForumContextFact[];
};
