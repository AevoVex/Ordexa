import { createTaskSchema, type TaskStatus } from "@ordexa/contracts";

export class TaskCommandError extends Error {}

const bullet = /^(?:[-*•]|\d{1,4}[.)])\s+/u;
const mention = /(?<![\p{L}\p{N}_@./])@[a-z\d_]{1,32}(?![\p{L}\p{N}_])/giu;

export function extractAssignees(text: string) {
  const usernames = new Set<string>();
  const body = text.replace(mention, handle => {
    usernames.add(handle.toLowerCase());
    return "";
  }).replace(/[ \t]{2,}/g, " ").trim();
  return { body, usernames: [...usernames] };
}

const listHeader = /^список\s*:\s*(.+)$/iu;

export function parseTaskReply(text: string) {
  const { body, usernames } = extractAssignees(text);
  const lines = body.split(/\r?\n/);
  const header = listHeader.exec(lines[0].trim());
  if (header) lines.shift();
  const listName = header?.[1].trim();
  if (listName && listName.length > 100) throw new TaskCommandError("Название списка должно быть не длиннее 100 символов.");
  const value = lines.join("\n").trim();
  const status: TaskStatus | undefined = isCompletion(value) || /^умеем[.!]?$/iu.test(value) ? "DONE"
    : /^(?:в работе|в процессе)[.!]?$/iu.test(value) ? "IN_PROGRESS" : undefined;
  return { usernames, listName, status };
}

export function planDate(value: string) {
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/u.exec(value);
  if (!match) throw new TaskCommandError("Укажите дату в формате ДД.ММ.ГГГГ.");
  const [, d, m, y] = match;
  const iso = `${y.length === 2 ? "20" + y : y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf()) || !date.toISOString().startsWith(iso)) throw new TaskCommandError("Проверьте дату плана.");
  return iso;
}

export function numberedLines(text: string) {
  const entries: { position: number; text: string }[] = [];
  for (const line of text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean)) {
    const match = /^([1-9]\d{0,3})[.)]\s+(.+)$/u.exec(line);
    if (match) entries.push({ position: Number(match[1]), text: match[2] });
    else if (entries.length) entries[entries.length - 1].text += "\n" + line;
    else return [];
  }
  if (new Set(entries.map(entry => entry.position)).size !== entries.length) {
    throw new TaskCommandError("Номер пункта повторяется. Проверьте нумерацию.");
  }
  return entries;
}

function taskMessageLines(text: string) {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const first = lines[0] ?? "";
  const header = listHeader.exec(first)
    ?? (bullet.test(lines[1] ?? "") ? /^(.+):$/u.exec(first) : null);
  if (header) lines.shift();
  return { lines, listName: header?.[1] };
}

export function taskMessagePositions(text: string, count: number): number[] {
  const { lines } = taskMessageLines(text);
  const entries = numberedLines(lines.join("\n"));
  if (entries.length === count) return entries.map(entry => entry.position);
  return Array.from({ length: count }, (_, index) => index + 1);
}

export function parseTaskMessage(text: string, status: TaskStatus, hasPhoto: boolean) {
  const { lines, listName } = taskMessageLines(text);
  const groups: string[][] = [];
  for (const line of lines) {
    if (!groups.length || bullet.test(line)) groups.push([]);
    groups[groups.length - 1].push(line.replace(bullet, ""));
  }
  if (!groups.length) groups.push([]);
  return groups.map(group => {
    const extracted = extractAssignees(group.join("\n"));
    const content = extracted.body.split("\n").map(line => line.trim()).filter(Boolean);
    const body = content.join("\n");
    const title = Array.from(content[0] ?? (hasPhoto ? "Задача с фото" : "")).slice(0, 160).join("");
    const parsed = createTaskSchema.safeParse({ title, description: body && body !== title ? body : undefined, listName, status });
    if (!parsed.success) throw new TaskCommandError("Проверьте название задачи и списка. После каждого маркера нужен текст задачи.");
    return { input: parsed.data, usernames: extracted.usernames };
  });
}

function isCompletion(text: string): boolean {
  const value = text.trim();
  return /^(?:✅\s*)?(?:задача\s+)?(?:готово|готова|выполнен[аоы]?|сделан[аоы]?|завершен[аоы]?|завершён|сделал[аи]?|выполнил[аи]?)[ \t]*(?:$|[.!,:;\n✅])/iu.test(value) && !value.endsWith("?");
}
