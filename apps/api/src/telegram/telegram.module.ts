import { Module } from "@nestjs/common";
import { TasksModule } from "../tasks/tasks.module";
import { TelegramService } from "./telegram.service";
import { PrismaModule } from "../prisma/prisma.module";
import { ReportsService } from "../reporting/reports.service";
import { LlmService } from "../llm/llm.service";

@Module({
  imports: [TasksModule, PrismaModule],
  providers: [TelegramService, ReportsService, LlmService],
})
export class TelegramModule {}
