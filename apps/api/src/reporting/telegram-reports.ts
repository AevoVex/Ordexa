import type { Bot } from "grammy";
import { displayDate, shiftDay } from "../telegram/daily-plan";
import { forumReply, forumTopicId } from "../telegram/forum-reply";
import { planDate, TaskCommandError } from "../telegram/task-parser";
import { duePublications, holidays, type Period } from "./calendar";
import type { ReportsService } from "./reports.service";
import { withLogContext } from "../observability/events";

const commands: Record<string, Period> = { report: "day", report_day: "day", report_week: "week", report_month: "month", report_all: "all" };

export function registerReportCommands(bot: Bot, reports: ReportsService, chatId: number) {
  const forum = bot.filter(ctx => ctx.chat?.id === chatId && ctx.chat.type === "supergroup" && ctx.chat.is_forum === true);
  for (const [command, period] of Object.entries(commands)) {
    forum.command(command, async ctx => {
      const current = shiftDay.format(ctx.msg.date * 1000);
      let day = current;
      try {
        if (ctx.match.trim()) day = planDate(ctx.match.trim());
      } catch (error) {
        if (!(error instanceof TaskCommandError)) throw error;
        await forumReply(ctx, `Укажите дату, например /${command} ${displayDate(current)}.`);
        return;
      }
      await reports.publish(ctx.api, chatId, forumTopicId(ctx.msg), period, day);
    });
  }
}

const moscowClock = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export async function publishDue(bot: Bot, reports: ReportsService, chatId: number, topic: number | undefined, now: Date, warn: (error: unknown) => void) {
  const [hours, minutes] = moscowClock.format(now).split(":").map(Number);
  if (hours < 15) return;
  const day = shiftDay.format(now);
  const off = await holidays(Number(day.slice(0, 4)));
  for (const job of duePublications(day, hours * 60 + minutes, off)) {
    await withLogContext({ trigger: "schedule", chatId, topicId: topic ?? 1, job, day }, async () => {
      try {
        await reports.deliver(bot.api, chatId, topic, job, day);
      } catch (error) {
        warn(error);
      }
    });
  }
}
