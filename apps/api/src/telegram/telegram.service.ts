import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AbortController } from "abort-controller";
import { Bot, GrammyError } from "grammy";
import type { Environment } from "../environment";
import { TasksService } from "../tasks/tasks.service";
import { registerForumHandlers } from "./forum.handlers";

function errorSummary(error: unknown): string {
  return error instanceof GrammyError ? `${error.method} returned Telegram error ${error.error_code}` : "request failed";
}

@Injectable()
export class TelegramService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(TelegramService.name);
  private readonly shutdown = new AbortController();
  private bot?: Bot;
  private polling?: Promise<void>;

  constructor(
    private readonly config: ConfigService<Environment, true>,
    private readonly tasks: TasksService,
  ) {}

  onApplicationBootstrap(): void {
    const token = this.config.get("TELEGRAM_BOT_TOKEN", { infer: true });
    const chatId = this.config.get("TELEGRAM_FORUM_CHAT_ID", { infer: true });
    if (!token || chatId === undefined) return;

    const bot = new Bot(token, { client: { timeoutSeconds: 15 } });
    registerForumHandlers(bot, this.tasks, chatId, this.config.get("TELEGRAM_INBOX_TOPIC_ID", { infer: true }));
    bot.catch(({ ctx, error }) => {
      this.logger.warn(`Telegram update ${ctx.update.update_id}: ${errorSummary(error)}`);
    });

    this.bot = bot;
    this.polling = this.startPolling(bot, chatId).catch((error: unknown) => {
      if (!this.shutdown.signal.aborted) this.logger.error(`Telegram polling stopped: ${errorSummary(error)}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.shutdown.abort();
    try {
      await this.bot?.stop();
    } catch (error) {
      this.logger.warn(`Could not confirm the last Telegram update: ${errorSummary(error)}`);
    }
    await this.polling;
  }

  private async startPolling(bot: Bot, chatId: number): Promise<void> {
    const signal = this.shutdown.signal;
    const chat = await bot.api.getChat(chatId, signal);
    if (chat.type !== "supergroup" || !chat.is_forum) {
      this.logger.error("TELEGRAM_FORUM_CHAT_ID must identify a Telegram supergroup with topics enabled");
      return;
    }

    const webhook = await bot.api.getWebhookInfo(signal);
    if (webhook.url) {
      this.logger.error("Telegram bot already has an active webhook. Long polling was not started.");
      return;
    }

    await bot.init(signal);
    if (signal.aborted) return;

    await bot.start({
      allowed_updates: ["message", "callback_query"],
      timeout: 10,
      onStart: ({ username }) => this.logger.log(`@${username} started polling for forum ${chatId}`),
    });
  }
}
