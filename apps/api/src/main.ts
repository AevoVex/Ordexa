import "reflect-metadata";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { AppModule } from "./app.module";
import type { Environment } from "./environment";
import { resolve } from "node:path";
import { configureEventLog, event } from "./observability/events";
import { HttpLog } from "./observability/http-log";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService<Environment, true>);
  const directory = config.get("ORDEXA_LOG_DIR", { infer: true });
  const logDir = directory === undefined ? resolve(__dirname, "../../../.ordexa-cache/logs") : directory;
  configureEventLog(logDir);
  app.useGlobalInterceptors(new HttpLog());
  event("api.starting", { port: config.get("PORT", { infer: true }), fileLogging: Boolean(logDir),
    telegramEnabled: Boolean(config.get("TELEGRAM_BOT_TOKEN", { infer: true })), llmEnabled: Boolean(config.get("LLM_ROUTER_API_KEY", { infer: true })) });
  app.enableShutdownHooks();

  const swaggerConfig = new DocumentBuilder()
    .setTitle("Ordexa API")
    .setVersion("0.1.0")
    .addBearerAuth()
    .build();
  SwaggerModule.setup("docs", app, () => SwaggerModule.createDocument(app, swaggerConfig));

  await app.listen(config.get("PORT", { infer: true }), "0.0.0.0");
  event("api.listening");
}

void bootstrap();
