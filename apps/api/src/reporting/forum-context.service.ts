import { Injectable } from "@nestjs/common";
import { LlmService } from "../llm/llm.service";
import { event } from "../observability/events";
import { PrismaService } from "../prisma/prisma.service";
import { forumMessageData, forumMessageForStorage, type ForumMessage } from "./forum-context";

const batchSize = 8;

@Injectable()
export class ForumContextService {
  constructor(private readonly db: PrismaService, private readonly llm: LlmService) {}

  async capture(message: ForumMessage) {
    await this.db.forumReportMessage.createMany({
      data: forumMessageForStorage(message),
      skipDuplicates: true,
    });
  }

  async analyzePending(chatId: string) {
    if (!this.llm.enabled) return;
    const now = new Date();
    const due = { chatId, analyzeAfter: { lte: now } };
    const candidates = await this.db.forumReportMessage.findMany({
      where: due, select: { id: true }, orderBy: [{ analyzeAfter: "asc" }, { id: "asc" }], take: batchSize,
    });
    if (!candidates.length) return;
    const reservedUntil = new Date(now.getTime() + 60_000);
    const rows = await this.db.forumReportMessage.updateManyAndReturn({
      where: { ...due, id: { in: candidates.map(row => row.id) } }, data: { analyzeAfter: reservedUntil },
      select: { id: true, topicId: true, data: true },
    });
    if (!rows.length) return;
    const messages = rows.sort((a, b) => a.id - b.id).flatMap(row => {
      const parsed = forumMessageData.safeParse(row.data);
      if (!parsed.success) return [];
      const { text, replyTo, taskNumber } = parsed.data;
      return [{ id: row.id, topicId: row.topicId, text: text.slice(0, 2000), replyTo, taskNumber }];
    });
    const result = messages.length ? await this.llm.extractForumFacts(messages) : undefined;
    const retryAt = new Date(Date.now() + 10 * 60_000);
    let analyzed = 0;
    await this.db.$transaction(rows.map(row => {
      const input = messages.find(message => message.id === row.id);
      const outputs = result?.messages.filter(message => message.id === row.id);
      const facts = outputs?.length === 1 ? outputs[0].facts : undefined;
      const valid = facts && input && facts.every(fact => fact.excerpt.trim() && input.text.includes(fact.excerpt));
      if (valid) analyzed++;
      return this.db.forumReportMessage.updateMany({
        where: { id: row.id, analyzeAfter: reservedUntil },
        data: valid ? { analysis: { version: 1, facts }, analyzeAfter: null } : { analyzeAfter: retryAt },
      });
    }));
    event("report.context.analyzed", { chatId, analyzed, retry: rows.length - analyzed });
  }
}
