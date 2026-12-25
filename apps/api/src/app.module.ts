import { resolve } from "node:path";
import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { validateEnvironment } from "./environment";
import { HealthController } from "./health.controller";
import { PrismaModule } from "./prisma/prisma.module";
import { TasksModule } from "./tasks/tasks.module";
import { TelegramModule } from "./telegram/telegram.module";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: resolve(__dirname, "../../../.env"),
      validate: validateEnvironment,
      skipProcessEnv: true,
    }),
    PrismaModule,
    TasksModule,
    TelegramModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
