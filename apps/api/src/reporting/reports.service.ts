import { Injectable } from "@nestjs/common";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { type Api, InputFile } from "grammy";
import { PrismaService } from "../prisma/prisma.service";
import { LlmService } from "../llm/llm.service";
import { event } from "../observability/events";
import { forumTasks } from "../tasks/tasks.service";
import { displayDate, shiftDay } from "../telegram/daily-plan";
import { offsetDay, periodStart, reportNames, type Period, type Publication } from "./calendar";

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
  constructor(private readonly db: PrismaService, private readonly llm: LlmService) {}

  async collect(chatId: number, period: Period, day: string) {
    const start = periodStart(period, day);
    const dates = { gte: start, lte: day };
    const times = { gte: start ? new Date(start + "T00:00:00+03:00") : undefined, lt: new Date(offsetDay(day, 1) + "T00:00:00+03:00") };
    const forum = forumTasks(chatId);
    const [tasks, journal, comments] = await this.db.$transaction([
      this.db.task.findMany({ where: { AND: [forum, { OR: [{ planDate: dates }, { planDate: null, createdAt: times }] }] },
        select: { number: true, title: true, status: true, planDate: true, createdAt: true }, orderBy: { number: "asc" } }),
      this.db.shiftReport.findMany({ where: { scope: { startsWith: `${chatId}:` }, day: dates },
        select: { day: true, author: true, text: true, photoFileId: true }, orderBy: [{ day: "asc" }, { messageId: "asc" }] }),
      this.db.taskComment.findMany({ where: { task: forum, createdAt: times },
        select: { createdAt: true, displayName: true, telegramId: true, text: true, photoFileId: true, task: { select: { number: true } } },
        orderBy: { id: "asc" } }),
    ], { isolationLevel: "RepeatableRead" });
    const entries = [
      ...journal.map(row => ({ day: row.day, author: row.author, text: row.text, photo: Boolean(row.photoFileId) })),
      ...comments.map(row => ({ day: shiftDay.format(row.createdAt), author: `#${row.task.number} · ${row.displayName ?? row.telegramId}`, text: row.text, photo: Boolean(row.photoFileId) })),
    ].sort((a, b) => a.day.localeCompare(b.day));
    const items = tasks.map(task => ({ day: task.planDate ?? shiftDay.format(task.createdAt), number: task.number, title: task.title, status: task.status }))
      .sort((a, b) => a.day.localeCompare(b.day) || a.number - b.number);
    const from = start ?? [items[0]?.day, entries[0]?.day, day].filter((s): s is string => !!s).sort()[0];
    return { title: reportNames[period], from: displayDate(from), to: displayDate(day), labels, items, entries };
  }

  async publish(api: Api, chatId: number, topic: number | undefined, period: Period, day: string) {
    const started = Date.now();
    event("report.collecting", { period, day });
    const data = await this.collect(chatId, period, day);
    event("report.collected", { period, day, tasks: data.items.length, entries: data.entries.length });
    const sections = await this.llm?.sections(data) ?? [];
    const options = { message_thread_id: topic === 1 ? undefined : topic };
    if (period !== "day") {
      event("report.pdf.rendering", { period, sections: sections.length });
      const pdf = await renderPdf({ ...data, sections });
      event("report.pdf.ready", { period, bytes: pdf.length });
      await api.sendDocument(chatId, new InputFile(pdf, `Ordexa-${period}-${day}.pdf`), { ...options, caption: `${data.title} · ${data.from} — ${data.to}` });
      event("report.sent", { period, day, format: "pdf", durationMs: Date.now() - started });
      return;
    }
    const counts = Object.entries(labels).map(([key, label]) => {
      const count = data.items.filter(item => item.status === key).length;
      return count ? `${label}: ${count}` : "";
    }).filter(Boolean);
    const highlights = data.entries.filter(entry => entry.text).slice(-3).map(entry => `• ${entry.text.slice(0, 220)}`);
    const open = data.items.filter(item => item.status !== "CANCELLED" && item.status !== "DONE");
    await api.sendMessage(chatId, [
      `Дневной отчёт · ${data.to}`, `Задач: ${data.items.length}`, counts.join(" · "),
      open.length ? "Открытые задачи" : "", ...open.slice(0, 5).map(item => `#${item.number} ${item.title}`),
      open.length > 5 ? `Ещё ${open.length - 5} · /tasks` : "",
      `Записей: ${data.entries.length} · Фото: ${data.entries.filter(entry => entry.photo).length}`,
      ...(sections.length ? sections.flatMap(section => [section.title, ...section.lines.map(line => "• " + line)]) : highlights),
    ].filter(Boolean).join("\n"), options);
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
