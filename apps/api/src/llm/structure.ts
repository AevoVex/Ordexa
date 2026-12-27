import { z } from "zod";
import { createTaskSchema, type TaskStatus } from "@ordexa/contracts";
import { extractAssignees } from "../telegram/task-parser";

export const messageStructure = z.strictObject({
  kind: z.enum(["tasks", "journal"]),
  tasks: z.array(z.strictObject({ title: z.string(), excerpt: z.string() })),
});

export function extractTasks(text: string, structure: z.infer<typeof messageStructure>, status: TaskStatus) {
  if (structure.kind !== "tasks" || !structure.tasks.length || structure.tasks.length > 20) return undefined;
  const items = [];
  const seen = new Set<string>();
  for (const { title, excerpt } of structure.tasks) {
    if (!excerpt.trim() || !text.includes(excerpt) || seen.has(excerpt)) return undefined;
    seen.add(excerpt);
    const parsed = createTaskSchema.safeParse({ title, description: excerpt, status });
    if (!parsed.success) return undefined;
    items.push({ input: parsed.data, usernames: extractAssignees(excerpt).usernames });
  }
  return items;
}

export const reportStructure = z.strictObject({
  results: z.array(z.int()), blockers: z.array(z.int()), next: z.array(z.int()),
});
const headings = { results: "Результаты", blockers: "Препятствия", next: "Следующие шаги" };
type ReportInput = {
  items: { day: string; number: number; status: string; title: string }[];
  entries: { day: string; text: string }[];
};

function sample<T>(rows: T[], max: number) {
  if (rows.length <= max) return rows;
  return Array.from({ length: max }, (_, i) => rows[Math.round(i * (rows.length - 1) / (max - 1))]);
}

export function reportFacts(data: ReportInput) {
  return [
    ...sample(data.items, 40).map(row => ({ day: row.day, status: row.status, text: `#${row.number} ${row.title}` })),
    ...sample(data.entries.filter(row => row.text.trim()), 40).map(row => ({ day: row.day, status: "journal", text: row.text.slice(0, 400) })),
  ];
}

export function reportSections(facts: ReturnType<typeof reportFacts>, selected: z.infer<typeof reportStructure>) {
  const sections = [];
  const used = new Set<number>();
  for (const key of ["results", "blockers", "next"] as const) {
    const lines: string[] = [];
    for (const index of selected[key]) {
      const fact = facts[index];
      if (!fact || used.has(index)) continue;
      if (fact.status !== "journal") {
        const allowed = key === "results" ? ["DONE"] : key === "blockers" ? ["BLOCKED"] : ["TODO", "IN_PROGRESS", "REVIEW"];
        if (!allowed.includes(fact.status)) continue;
      }
      lines.push(fact.text.length > 150 ? fact.text.slice(0, 149) + "…" : fact.text);
      used.add(index);
      if (lines.length === 2) break;
    }
    if (lines.length) sections.push({ title: headings[key], lines });
  }
  return sections;
}
