import { z } from "zod";

export type Period = "day" | "week" | "month" | "all";
export type Publication = "reminder" | Exclude<Period, "all">;
export const reportNames: Record<Period, string> = {
  day: "Дневной отчёт", week: "Недельный отчёт", month: "Месячный отчёт", all: "Отчёт за всё время",
};

export function offsetDay(day: string, offset: number) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function periodStart(period: Period, day: string) {
  if (period === "all") return undefined;
  if (period === "month") return day.slice(0, 7) + "-01";
  if (period === "week") return offsetDay(day, -(new Date(day).getUTCDay() + 6) % 7);
  return day;
}

// Five-day federal calendars including transfers (Government decrees 1466 and 1187).
function bundledHolidays(year: number) {
  const extra = year === 2026 ? ["01-09", "03-09", "05-11", "12-31"]
    : ["02-22", "05-03", "05-10", "06-14", "11-05", "12-31"];
  const off = new Set(["01-01", "01-02", "01-03", "01-04", "01-05", "01-06", "01-07", "01-08",
    "02-23", "03-08", "05-01", "05-09", "06-12", "11-04", ...extra].map(date => `${year}-${date}`));
  for (let day = year + "-01-01"; day <= year + "-12-31"; day = offsetDay(day, 1)) {
    if ([0, 6].includes(new Date(day).getUTCDay())) off.add(day);
  }
  if (year === 2027) off.delete("2027-02-20");
  return off;
}
const annualSchema = z.object({
  year: z.number(), months: z.array(z.object({ month: z.int().min(1).max(12), days: z.string().regex(/^\d{1,2}[+*]?(,\d{1,2}[+*]?)*$/) })).length(12),
  statistic: z.object({ holidays: z.int().positive() }),
});
const calendars = new Map<number, Set<string>>();

export async function holidays(year: number) {
  const cached = calendars.get(year);
  if (cached) return cached;
  if (year === 2026 || year === 2027) {
    const off = bundledHolidays(year);
    calendars.set(year, off);
    return off;
  }
  const response = await fetch(`https://xmlcalendar.ru/data/ru/${year}/calendar.json`, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Russian work calendar unavailable for ${year}`);
  const data = annualSchema.parse(await response.json());
  if (data.year !== year || new Set(data.months.map(m => m.month)).size !== 12) throw new Error("Incomplete work calendar");
  const off = new Set<string>();
  data.months.forEach(({ days, month }) => {
    for (const token of days.split(",")) {
      if (!token.endsWith("*")) off.add(`${year}-${String(month).padStart(2, "0")}-${String(parseInt(token, 10)).padStart(2, "0")}`);
    }
  });
  if (off.size !== data.statistic.holidays) throw new Error("Work calendar totals do not match");
  calendars.set(year, off);
  return off;
}

export function duePublications(day: string, minute: number, daysOff: Set<string>): Publication[] {
  if (daysOff.has(day)) return [];
  const friday = new Date(day).getUTCDay() === 5;
  const hour = friday ? 15 : 16;
  if (minute < hour * 60 + 40) return [];
  if (minute < hour * 60 + 55) return ["reminder"];
  const jobs: Publication[] = ["day"];
  if (friday) jobs.push("week");
  let next = offsetDay(day, 1);
  while (next.slice(0, 7) === day.slice(0, 7) && daysOff.has(next)) next = offsetDay(next, 1);
  if (next.slice(0, 7) !== day.slice(0, 7)) jobs.push("month");
  return jobs;
}
