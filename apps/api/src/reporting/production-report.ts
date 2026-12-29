import type { TaskStatus } from "@ordexa/contracts";
import { z } from "zod";
import type { ReportContextMessage } from "./forum-context";

const evidence = z.strictObject({ id: z.int(), excerpt: z.string().min(1).max(240) });
export const productionSelectionSchema = z.strictObject({
  work: z.array(z.strictObject({
    title: z.string().min(1).max(140),
    status: z.enum(["DONE", "IN_PROGRESS", "REVIEW", "BLOCKED", "CANCELLED", "UNCONFIRMED"]),
    assignment: evidence.nullable(),
    update: evidence.nullable(),
    outcome: z.string().max(180),
  })).max(32),
});

export type ProductionSelection = z.infer<typeof productionSelectionSchema>;
type WorkStatus = TaskStatus | "UNCONFIRMED";
type ProductionTask = { day: string; number: number; status: TaskStatus; title: string; planned: boolean; sourceKey?: string | null };
export type ProductionData = {
  fromDay: string;
  toDay: string;
  items: ProductionTask[];
  entries: { day: string; text: string; sourceKey?: string; taskNumber?: number }[];
  context?: ReportContextMessage[];
};

type Source = {
  id: number;
  day: string;
  text: string;
  topicId?: number;
  messageId?: number;
  replyTo?: number;
};
export type ProductionModelInput = (Source & { contextOnly?: boolean })[];
export type ProductionAnalysis = { input: ProductionModelInput; result?: ProductionSelection };

type WorkRow = {
  title: string;
  status: WorkStatus;
  number?: number;
  planned?: boolean;
  assignedOn?: string;
  updatedOn?: string;
  outcome: string;
};

type Reference = { source: ProductionModelInput[number]; excerpt: string };
type ForumWork = WorkRow & { assignment?: Reference; update?: Reference };

const explicitAssignment = /задач|поруч|необходим|нужно|требуется|предстоит|на утро|на завтра|(?:состав|подготов|провер|выполн|собра|очист|разобра|установ|заполн|пополн|расстав|выровня|протере|навести|отвез|перенес|перевез|привез|вывез)[а-яё]*(?:ть|ти)/iu;
const completed = /выполнил|выполнен|заверш[её]н|завершили|закончил|сделал|собрал|разобрал|перебрал|переставил|перен[её]с|переместил|перемещ[её]н|перев[её]з|увез|установил|установлен|проверил|проверен|устранил|устран[её]н|прот[её]р|очистил|почистил|отмыл|дочистил|убрал|произвед[её]н|подписан|согласован|сдали|отправил|отправлен|выровнял|выровнен|разложил|разместил|расклеил|пополнил|пополнен|наполнил|зафиксировал|записал|прогнали|решили|отработал|подготовил|подготовлен|промаркировал|промаркирован|готово/iu;
const negatedCompletion = /не\s+(?:удалось|все|полностью|до конца)|планиру|предстоит|сделаем|выполним/iu;
const progress = /в работе|в процессе|начал|приступил|ещ[её]\s+не закончил|продолжа/iu;
const blocker = /не работ|не уда[её]тся|нет\s|отсутств|ожида|жд[её]м|неисправ|заблокир|останов|не хватает|ошибк|меша(?:ет|ют)/iu;
const cancellation = /отмен|снят[оаы]?\s+с плана|сняли\s+с плана/iu;
const review = /на проверк|на согласован|переда[лн].{0,30}(?:провер|согласован)/iu;
const numberedStatus = /^\s*(\d{1,2})[.)]\s*(?:готово|в работе|в процессе|отменено)\s*[.!]?\s*$/iu;
const statusSignals = { DONE: completed, IN_PROGRESS: progress, REVIEW: review, BLOCKED: blocker, CANCELLED: cancellation };
const genericOutcome = /^(?:(?:пункт\s+\d+|работа|задача)\s+(?:выполнен[ао]?|в работе|вед[её]тся|продолжается)|готово)[.!]?$/iu;

export function compact(text: string, limit = 220) {
  const clean = text.replace(/\s+/gu, " ").trim();
  return clean.length <= limit ? clean : clean.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "").trimEnd() + "…";
}

function substantial(text: string) {
  return (text.match(/[\p{L}\p{N}]+/gu) ?? []).length >= 2 && /\p{L}{3}/u.test(text);
}

const normalized = (text: string) => compact(text, text.length).replace(/[.!;,\s]+$/u, "").toLowerCase();
const messageKey = (key?: string | null) => key?.replace(/:item:\d+$/u, "");
const signals = [explicitAssignment, ...Object.values(statusSignals)];

export function productionSources(data: ProductionData) {
  const registered = new Set(data.items.map(task => messageKey(task.sourceKey)).filter(Boolean));
  const context = data.context ?? [];
  const byMessage = new Map(context.map(row => [row.messageId, row]));
  const linkedToRegisteredTask = (row: ReportContextMessage) => row.taskNumber !== undefined ||
    registered.has(row.sourceKey) || (row.replyTo !== undefined && registered.has(byMessage.get(row.replyTo)?.sourceKey));
  const seen = new Set([...registered, ...context.map(row => row.sourceKey)]);
  const records = context.filter(row => !linkedToRegisteredTask(row) &&
    ((substantial(row.text) && (row.facts?.some(fact => fact.kind !== "observation" && substantial(fact.excerpt)) ||
      signals.some(signal => signal.test(row.text)))) ||
      (row.replyTo !== undefined && explicitAssignment.test(byMessage.get(row.replyTo)?.text ?? "") &&
        Object.values(statusSignals).some(signal => signal.test(row.text)))));
  const sources: Omit<Source, "id">[] = records.map(({ day, text, topicId, messageId, replyTo }) =>
    ({ day, text: text.trim().slice(0, 1800), topicId, messageId, replyTo }));
  for (const entry of data.entries) {
    if (entry.taskNumber !== undefined || (entry.sourceKey && seen.has(entry.sourceKey)) ||
      !substantial(entry.text) || !signals.some(signal => signal.test(entry.text))) continue;
    if (entry.sourceKey) seen.add(entry.sourceKey);
    sources.push({ day: entry.day, text: entry.text.trim().slice(0, 1800) });
  }
  return sources.sort((a, b) => a.day.localeCompare(b.day)).map((row, id) => ({ ...row, id }));
}

export function productionModelBatches(sources: Source[]): ProductionModelInput[] {
  const byMessage = new Map(sources.filter(row => row.messageId !== undefined).map(row => [row.messageId, row]));
  const batches: ProductionModelInput[] = [];
  const size = 12;
  for (let offset = 0; offset < sources.length; offset += size) {
    const batch = sources.slice(offset, offset + size);
    const context = new Map<number, Source>();
    for (const row of batch) {
      let head = byMessage.get(row.replyTo);
      for (let hops = 0; head && hops < 4; hops++) {
        if (!batch.includes(head)) context.set(head.id, head);
        head = byMessage.get(head.replyTo);
      }
    }
    const nearby = sources.slice(Math.max(0, offset - 3), offset).filter(row => row.day === batch[0].day);
    for (const row of nearby) context.set(row.id, row);
    const parents = [...context.values()].slice(0, 8).map(row => ({ ...row, contextOnly: true }));
    batches.push([...parents, ...batch].sort((a, b) => a.id - b.id));
  }
  return batches;
}

function findReference(ref: z.infer<typeof evidence> | null, byId: ReadonlyMap<number, ProductionModelInput[number]>) {
  if (!ref) return undefined;
  const source = byId.get(ref.id);
  const excerpt = ref.excerpt.trim();
  return source?.text.includes(excerpt) && excerpt ? { source, excerpt } : undefined;
}

function sameReference(a?: Reference, b?: Reference) {
  if (!a || !b || a.source.id !== b.source.id) return false;
  const first = normalized(a.excerpt);
  const second = normalized(b.excerpt);
  return first === second || (Math.min(first.length, second.length) >= 18 && (first.includes(second) || second.includes(first)));
}

function formalText(text: string, limit: number) {
  const clean = compact(text, limit);
  return /(?:https?:\/\/|t\.me\/|@|[\p{Extended_Pictographic}])/iu.test(clean) ? "" : clean;
}

function supportedNumbers(text: string, sources: string) {
  const numbers = (value: string) => (value.match(/\d+(?:[.,]\d+)?/gu) ?? []).map(number => Number(number.replace(",", ".")));
  const present = new Set(numbers(sources));
  return numbers(text).every(number => present.has(number));
}

function statusSupported(status: keyof typeof statusSignals, update: Reference, assignment?: Reference) {
  const { text, replyTo } = update.source;
  const offset = text.indexOf(update.excerpt);
  const before = text.slice(0, offset);
  const after = text.slice(offset + update.excerpt.length);
  const fullLine = before.slice(before.lastIndexOf("\n") + 1) + update.excerpt + after.split("\n", 1)[0];
  if ((!assignment && status !== "DONE") || (assignment && update.source.id < assignment.source.id) ||
    !statusSignals[status].test(update.excerpt) || fullLine.trimEnd().endsWith("?")) return false;
  if (status === "DONE") {
    const negatedVerb = [...update.excerpt.matchAll(/(?:^|\s)не\s+([а-яё]+)/giu)].some(match => completed.test(match[1]));
    if (negatedVerb || negatedCompletion.test(update.excerpt) || /(?:^|\s)не\s+$/iu.test(before)) return false;
  }
  if (status === "IN_PROGRESS" && /(?:в работе|в процессе)\s+будет|будет\s+в работе|приступим|начн[её]м/iu.test(fullLine)) return false;
  const numbered = numberedStatus.exec(update.excerpt);
  if (numbered) {
    return !!assignment && assignment.source.messageId !== undefined && replyTo === assignment.source.messageId &&
      /^\s*(\d{1,2})[.)]\s/u.exec(assignment.excerpt)?.[1] === numbered[1];
  }
  return substantial(update.excerpt) && !/^(?:задача\s+)?(?:выполнена|готово|в работе)[.!]?$/iu.test(update.excerpt);
}

function forumRows(analysis: ProductionAnalysis[]) {
  const rows: ForumWork[] = [];
  for (const { input, result } of analysis) {
    const byId = new Map(input.map(row => [row.id, row]));
    for (const item of result?.work ?? []) {
      const assignment = findReference(item.assignment, byId);
      if (item.assignment && !assignment) continue;
      if (assignment && (!substantial(assignment.excerpt) || assignment.excerpt.includes("?") ||
        !explicitAssignment.test(assignment.source.text) || completed.test(assignment.excerpt))) continue;
      const title = formalText(item.title, 140);
      if (!substantial(title) || title.includes("?")) continue;
      const candidate = findReference(item.update, byId);
      const update = item.status !== "UNCONFIRMED" && candidate && statusSupported(item.status, candidate, assignment)
        ? candidate : undefined;
      if (![assignment, update].some(ref => ref && !ref.source.contextOnly)) continue;
      const sourceText = [assignment?.source.text, update?.source.text].filter(Boolean).join(" ");
      if (!supportedNumbers(title, sourceText)) continue;
      const status = update ? item.status : "UNCONFIRMED";
      const outcome = update ? formalText(item.outcome, 180) : "";
      const row = { title, status, assignedOn: assignment?.source.day, updatedOn: update?.source.day,
        outcome: genericOutcome.test(outcome) || !supportedNumbers(outcome, sourceText) ? "" : outcome, assignment, update };
      const existing = rows.findIndex(previous => sameReference(previous.assignment, assignment) ||
        ((!previous.assignment || !assignment) && sameReference(previous.update, update)));
      if (existing < 0) rows.push(row);
      else {
        const previous = rows[existing];
        const latest = (update?.source.id ?? -1) > (previous.update?.source.id ?? -1) ? row : previous;
        const owner = previous.assignment ? previous : row;
        rows[existing] = { ...latest, title: owner.assignment ? owner.title : latest.title,
          assignment: owner.assignment, assignedOn: owner.assignedOn };
      }
    }
  }
  return rows.map(({ assignment: _assignment, update: _update, ...row }) => row);
}

export function productionReport(data: ProductionData, analysis: ProductionAnalysis[], area: string) {
  const registered: WorkRow[] = data.items.map(task => ({
    title: compact(task.title, 240), number: task.number, planned: task.planned,
    status: task.status, assignedOn: task.day, outcome: "",
  }));
  const fromForum = forumRows(analysis);
  const assigned = [...registered, ...fromForum.filter(work => work.assignedOn)]
    .sort((a, b) => (a.assignedOn ?? "").localeCompare(b.assignedOn ?? "") || (a.number ?? 0) - (b.number ?? 0));
  const plan = registered.filter(work => work.planned && work.status !== "CANCELLED");
  return {
    area, from: data.fromDay, to: data.toDay,
    registeredCount: registered.length,
    unreconciledBatches: analysis.filter(batch => !batch.result).length,
    plan: { count: plan.length, done: plan.filter(work => work.status === "DONE").length },
    done: assigned.filter(work => work.status === "DONE"),
    open: assigned.filter(work => work.status !== "DONE" && work.status !== "CANCELLED"),
    cancelled: assigned.filter(work => work.status === "CANCELLED"),
    additional: fromForum.filter(work => !work.assignedOn && work.status === "DONE")
      .sort((a, b) => (a.updatedOn ?? "").localeCompare(b.updatedOn ?? "")),
  };
}

export type ProductionReport = ReturnType<typeof productionReport>;
