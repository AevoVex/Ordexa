import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AbortController } from "abort-controller";
import { Bot } from "grammy";
import type { Environment } from "../environment";
import { TasksService } from "../tasks/tasks.service";
import { registerForumHandlers } from "./forum.handlers";
import { ReportsService } from "../reporting/reports.service";
import { LlmService } from "../llm/llm.service";
import { publishDue, registerReportCommands } from "../reporting/telegram-reports";
import { ForumContextService } from "../reporting/forum-context.service";
import { trackForumContext } from "./forum-context.middleware";

import { event, errorFields } from "../observability/events";
import { traceUpdates, updateFields } from "./update-log";

@Injectable()
export class TelegramService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly shutdown = new AbortController();
  private bot?: Bot;
  private polling?: Promise<void>;
  private reportTimer?: NodeJS.Timeout;
  private reportTick?: Promise<void>;
  private contextTick?: Promise<void>;

  constructor(
    private readonly config: ConfigService<Environment, true>,
    private readonly tasks: TasksService,
    private readonly reports: ReportsService,
    private readonly llm: LlmService,
    private readonly forumContext: ForumContextService,
  ) {}

  onApplicationBootstrap(): void {
    const token = this.config.get("TELEGRAM_BOT_TOKEN", { infer: true });
    const chatId = this.config.get("TELEGRAM_FORUM_CHAT_ID", { infer: true });
    if (!token || chatId === undefined) return;

    const bot = new Bot(token, { client: { timeoutSeconds: 15 } });
    const databasePort = Number(new URL(this.config.get("DATABASE_URL", { infer: true })).port || 5432);
    bot.use(traceUpdates(chatId));
    bot.use(trackForumContext(chatId, this.forumContext));
    registerReportCommands(bot, this.reports, chatId);
    registerForumHandlers(bot, this.tasks, chatId, this.config.get("TELEGRAM_INBOX_TOPIC_ID", { infer: true }), this.llm);
    bot.catch(({ ctx, error }) => {
      event("telegram.update.failed", { ...updateFields(ctx), ...errorFields(error, databasePort) }, "error");
    });

    this.bot = bot;
    this.polling = this.startPolling(bot, chatId, databasePort).catch((error: unknown) => {
      if (!this.shutdown.signal.aborted) event("telegram.polling.failed", errorFields(error), "error");
    });
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.reportTimer);
    this.shutdown.abort();
    try {
      await this.bot?.stop();
    } catch (error) {
      event("telegram.stop.failed", errorFields(error), "warn");
    }
    await this.polling;
    await this.reportTick;
    await this.contextTick;
  }

  private async startPolling(bot: Bot, chatId: number, databasePort: number): Promise<void> {
    const signal = this.shutdown.signal;
    const chat = await bot.api.getChat(chatId, signal);
    if (chat.type !== "supergroup" || !chat.is_forum) {
      event("telegram.polling.disabled", { reason: "configured chat must be a supergroup with topics" }, "error");
      return;
    }

    const webhook = await bot.api.getWebhookInfo(signal);
    if (webhook.url) {
      event("telegram.polling.disabled", { reason: "active webhook" }, "error");
      return;
    }

    await bot.init(signal);
    if (signal.aborted) return;

    await bot.start({
      allowed_updates: ["message", "callback_query"],
      timeout: 10,
      onStart: () => {
        event("telegram.polling.started", { chatId });
        const topic = this.config.get("TELEGRAM_INBOX_TOPIC_ID", { infer: true });
        const warn = (error: unknown) => event("report.schedule.failed", errorFields(error, databasePort), "warn");
        const tick = () => {
          if (signal.aborted) return;
          if (!this.reportTick) {
            this.reportTick = publishDue(bot, this.reports, chatId, topic, new Date(), warn)
              .catch(warn).finally(() => { this.reportTick = undefined; });
          }
          if (!this.contextTick) {
            this.contextTick = this.forumContext.analyzePending(String(chatId))
              .catch(error => event("report.context.failed", errorFields(error, databasePort), "warn"))
              .finally(() => { this.contextTick = undefined; });
          }
        };
        this.reportTimer = setInterval(tick, 30000);
        tick();
      },
    });
  }
}
