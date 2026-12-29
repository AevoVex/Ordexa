import type { TaskStatus } from "@ordexa/contracts";

type ReportTask = { number: number; title: string; status: TaskStatus };
type ReportEntry = { text: string; photo: boolean };
type ReportSection = { title: string; lines: string[] };

const openGroups = [
  ["BLOCKED", "⛔", "Заблокировано"],
  ["REVIEW", "🔎", "На проверке"],
  ["IN_PROGRESS", "🟡", "В работе"],
  ["TODO", "⚪", "К выполнению"],
  ["BACKLOG", "📥", "Бэклог"],
] as const;

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function shortLine(text: string, limit: number): string {
  const line = text.replace(/\s+/gu, " ").trim();
  if (line.length <= limit) return line;
  return line.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "").trimEnd() + "…";
}

function taskLine(task: ReportTask): string {
  return `• <b>#${task.number}</b> ${escapeHtml(shortLine(task.title, 160))}`;
}

export function formatDailyReport(
  data: { to: string; items: ReportTask[]; entries: ReportEntry[] },
  sections: ReportSection[],
): string {
  const groups = openGroups.map(([status, icon, label]) => ({
    icon, label, tasks: data.items.filter(task => task.status === status),
  }));
  const openCount = groups.reduce((count, group) => count + group.tasks.length, 0);
  const done = data.items.filter(task => task.status === "DONE");
  const cancelled = data.items.filter(task => task.status === "CANCELLED").length;
  const photos = data.entries.filter(entry => entry.photo).length;
  const blocks = [
    `📋 <b>Дневной отчёт</b> · ${escapeHtml(data.to)}`,
    [
      `Задач: <b>${data.items.length}</b> · Открыто: <b>${openCount}</b>`,
      `Готово: <b>${done.length}</b> · Отменено: <b>${cancelled}</b>`,
    ].join("\n"),
  ];

  const shown = new Set<string>();
  const markShown = ({ number, title }: ReportTask) => {
    const text = `#${number} ${title}`;
    shown.add(shortLine(text.length > 150 ? text.slice(0, 149) + "…" : text, 150));
  };
  const completed = done.slice(0, 4);
  if (completed.length) {
    completed.forEach(markShown);
    const remaining = done.length - completed.length;
    blocks.push(["✅ <b>Выполнено</b>", ...completed.map(taskLine),
      ...(remaining ? [`Ещё выполнено: ${remaining}`] : [])].join("\n"));
  }

  if (openCount) {
    const lines = ["📌 <b>Открытые задачи</b>"];
    let remaining = 7;
    for (const { icon, label, tasks } of groups) {
      if (!tasks.length) continue;
      const visible = tasks.slice(0, remaining);
      remaining -= visible.length;
      visible.forEach(markShown);
      lines.push(`${icon} <b>${label} · ${tasks.length}</b>`, ...visible.map(taskLine));
    }
    if (openCount > 7) lines.push(`Ещё открытых: ${openCount - 7} · /tasks`);
    blocks.push(lines.join("\n"));
  }

  blocks.push(`📝 <b>Журнал смены</b>\nЗаписей: <b>${data.entries.length}</b> · Фото: <b>${photos}</b>`);
  const seen = new Set<string>();
  const highlights: string[] = [];
  for (const section of sections.slice(0, 3)) {
    const lines: string[] = [];
    for (const raw of section.lines) {
      const line = shortLine(raw, 150);
      if (!line || seen.has(line) || shown.has(line)) continue;
      seen.add(line);
      lines.push(`• ${escapeHtml(line)}`);
      if (lines.length === 2) break;
    }
    if (lines.length) highlights.push([`<b>${escapeHtml(shortLine(section.title, 40))}</b>`, ...lines].join("\n"));
  }
  if (highlights.length) {
    blocks.push(...highlights);
  } else {
    const notes = data.entries.map(entry => shortLine(entry.text, 180)).filter(Boolean).slice(-3);
    if (notes.length) blocks[blocks.length - 1] += "\n" + notes.map(note => `• ${escapeHtml(note)}`).join("\n");
  }

  return blocks.join("\n\n");
}
