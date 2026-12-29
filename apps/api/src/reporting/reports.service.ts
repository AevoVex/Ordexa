import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { type Api, InputFile } from "grammy";
import { PrismaService } from "../prisma/prisma.service";
import { LlmService } from "../llm/llm.service";
import { event } from "../observability/events";
import type { Environment } from "../environment";
import { forumTasks } from "../tasks/tasks.service";
import { displayDate, shiftDay } from "../telegram/daily-plan";
import { offsetDay, periodStart, reportNames, type Period, type Publication } from "./calendar";
import { formatDailyReport } from "./daily-report";
import { forumAnalysisSchema, forumMessageData, type ReportContextMessage } from "./forum-context";
import { productionModelBatches, productionReport, productionSources, type ProductionAnalysis } from "./production-report";
import { renderProductionPdf } from "./production-pdf";

const labels = {
  TODO: "К выполнению", IN_PROGRESS: "В работе", DONE: "Готово", BLOCKED: "Заблокировано",
  CANCELLED: "Отменено", REVIEW: "На проверке", BACKLOG: "Бэклог",
};

function renderPdf(data: object): Promise<Buffer> {
  return new Promise((accept, reject) => {
    const file = resolve(__dirname, "../../scripts/report_pdf.py");
    const child = spawn(process.platform === "win32" ? "python" : "python3", [file], {
      windowsHide: true, timeout: 90000, env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });
    const chunks: Buffer[] = [];
    let diagnostic = "";
    child.stderr.on("data", chunk => { diagnostic = (diagnostic + chunk).slice(-1000); });
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", code => {
      if (code !== 0) reject(new Error(`PDF renderer failed: ${diagnostic}`));
      else accept(Buffer.concat(chunks));
    });
    child.stdin.end(JSON.stringify(data));
  });
}

@Injectable()
export class ReportsService {
  constructor(private readonly db: PrismaService, private readonly llm: LlmService,
    private readonly config: ConfigService<Environment, true>) {}

  async collect(chatId: number, period: Period, day: string, from?: string, contextLimit: number | null = 400) {
    const start = from ?? periodStart(period, day);
    const dates = { gte: start, lte: day };
    const times = { gte: start ? new Date(start + "T00:00:00+03:00") : undefined, lt: new Date(offsetDay(day, 1) + "T00:00:00+03:00") };
    const forum = forumTasks(chatId);
    const [tasks, journal, comments, forumMessages] = await this.db.$transaction([
      this.db.task.findMany({ where: { AND: [forum, { OR: [{ planDate: dates }, { planDate: null, createdAt: times }] }] },
        select: { number: true, title: true, status: true, planDate: true, createdAt: true, sourceKey: true }, orderBy: { number: "asc" } }),
      this.db.shiftReport.findMany({ where: { scope: { startsWith: `${chatId}:` }, day: dates },
        select: { day: true, author: true, text: true, photoFileId: true, messageId: true }, orderBy: [{ day: "asc" }, { messageId: "asc" }] }),
      this.db.taskComment.findMany({ where: { task: forum, createdAt: times },
        select: { createdAt: true, displayName: true, telegramId: true, text: true, photoFileId: true, sourceKey: true, task: { select: { number: true } } },
        orderBy: { id: "asc" } }),
      this.db.forumReportMessage.findMany({ where: { chatId: String(chatId), sentAt: times },
        select: { sentAt: true, topicId: true, messageId: true, data: true, analysis: true },
        orderBy: [{ sentAt: "desc" }, { id: "desc" }], take: contextLimit ?? undefined }),
    ], { isolationLevel: "RepeatableRead" });
    const commentSource = (key?: string | null) => key?.replace(/:reply:\d+$/u, "");
    const commentTasks = new Map<string, number | null>();
    for (const comment of comments) {
      const sourceKey = commentSource(comment.sourceKey);
      if (!sourceKey) continue;
      const previous = commentTasks.get(sourceKey);
      commentTasks.set(sourceKey, previous === undefined || previous === comment.task.number ? comment.task.number : null);
    }
    const entries = [
      ...journal.map(row => ({ day: row.day, author: row.author, text: row.text, photo: Boolean(row.photoFileId),
        sourceKey: `telegram:${chatId}:${row.messageId}` })),
      ...comments.map(row => ({ day: shiftDay.format(row.createdAt), author: `#${row.task.number} · ${row.displayName ?? row.telegramId}`, text: row.text, photo: Boolean(row.photoFileId),
        sourceKey: commentSource(row.sourceKey), taskNumber: row.task.number })),
    ].sort((a, b) => a.day.localeCompare(b.day));
    const context: ReportContextMessage[] = forumMessages.reverse().flatMap(row => {
      const payload = forumMessageData.safeParse(row.data);
      if (!payload.success) return [];
      const analysis = forumAnalysisSchema.safeParse(row.analysis);
      const sourceKey = `telegram:${chatId}:${row.messageId}`;
      return [{ day: shiftDay.format(row.sentAt), sentAt: row.sentAt.toISOString(), topicId: row.topicId, messageId: row.messageId,
        sourceKey, text: payload.data.text,
        replyTo: payload.data.replyTo, taskNumber: payload.data.taskNumber ?? commentTasks.get(sourceKey) ?? undefined,
        facts: analysis.data?.facts }];
    });
    const items = tasks.map(task => ({ day: task.planDate ?? shiftDay.format(task.createdAt), number: task.number, title: task.title,
      status: task.status, planned: task.planDate !== null, sourceKey: task.sourceKey }))
      .sort((a, b) => a.day.localeCompare(b.day) || a.number - b.number);
    const first = start ?? [items[0]?.day, entries[0]?.day, context[0]?.day, day].filter((s): s is string => !!s).sort()[0];
    return { title: reportNames[period], from: displayDate(first), to: displayDate(day), labels, items, entries, context };
  }

  async publishProduction(api: Api, chatId: number, topic: number | undefined, from: string, to: string, monthly = false) {
    const started = Date.now();
    const period = monthly ? "month" : "period";
    event("report.collecting", { period, from, day: to });
    const collected = await this.collect(chatId, "month", to, from, null);
    const data = { ...collected, fromDay: from, toDay: to };
    const batches = productionModelBatches(productionSources(data));
    const analysis: ProductionAnalysis[] = [];
    for (let offset = 0; offset < batches.length; offset += 3) {
      analysis.push(...await Promise.all(batches.slice(offset, offset + 3).map(async input => ({
        input, result: await this.llm?.productionDetails(input),
      }))));
    }
    const areaName = this.config?.get("REPORT_AREA_NAME", { infer: true });
    const area = areaName ? `Производственная линия / ${areaName}` : "Производственная линия";
    event("report.pdf.rendering", { period, tasks: data.items.length, entries: data.entries.length, contextMessages: data.context.length });
    const pdf = await renderProductionPdf(productionReport(data, analysis, area));
    const file = monthly ? `Ordexa-month-${to}.pdf` : `Ordexa-period-${from}-${to}.pdf`;
    await api.sendDocument(chatId, new InputFile(pdf, file), { message_thread_id: topic === 1 ? undefined : topic,
      caption: `Отчёт о выполнении задач · ${displayDate(from)} - ${displayDate(to)}` });
    event("report.sent", { period, day: to, format: "pdf", durationMs: Date.now() - started });
  }

  async publish(api: Api, chatId: number, topic: number | undefined, period: Period, day: string) {
    if (period === "month") return this.publishProduction(api, chatId, topic, periodStart(period, day)!, day, true);
    const started = Date.now();
    event("report.collecting", { period, day });
    const { context, ...data } = await this.collect(chatId, period, day);
    event("report.collected", { period, day, tasks: data.items.length, entries: data.entries.length, contextMessages: context?.length });
    const sections = await this.llm?.sections({ ...data, context }) ?? [];
    const options = { message_thread_id: topic === 1 ? undefined : topic };
    if (period !== "day") {
      event("report.pdf.rendering", { period, sections: sections.length });
      const pdf = await renderPdf({ ...data, sections });
      event("report.pdf.ready", { period, bytes: pdf.length });
      await api.sendDocument(chatId, new InputFile(pdf, `Ordexa-${period}-${day}.pdf`), { ...options, caption: `${data.title} · ${data.from} — ${data.to}` });
      event("report.sent", { period, day, format: "pdf", durationMs: Date.now() - started });
      return;
    }
    await api.sendMessage(chatId, formatDailyReport(data, sections), {
      ...options, parse_mode: "HTML", link_preview_options: { is_disabled: true },
    });
    event("report.sent", { period, day, format: "text", durationMs: Date.now() - started });
  }

  async deliver(api: Api, chatId: number, topic: number | undefined, job: Publication, day: string) {
    const key = `${chatId}:${day}:${job}`;
    const now = new Date();
    const leaseUntil = new Date(now.getTime() + 5 * 60000);
    const inserted = await this.db.reportDelivery.createMany({ data: { key, leaseUntil }, skipDuplicates: true });
    if (!inserted.count) {
      const claimed = await this.db.reportDelivery.updateMany({ where: { key, sentAt: null, leaseUntil: { lte: now } }, data: { leaseUntil } });
      if (!claimed.count) return;
    }
    if (job === "reminder") {
      await api.sendMessage(chatId, "Скоро отчёт за смену. Отметьте статусы задач и приложите фотоотчёты. План на сегодня: /today", { message_thread_id: topic === 1 ? undefined : topic });
    } else await this.publish(api, chatId, topic, job, day);
    await this.db.reportDelivery.update({ where: { key }, data: { sentAt: new Date() } });
    event("report.delivery.recorded", { job, day });
  }
}
