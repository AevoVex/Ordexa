import { Module } from "@nestjs/common";
import { TasksModule } from "../tasks/tasks.module";
import { TelegramService } from "./telegram.service";
import { PrismaModule } from "../prisma/prisma.module";
import { ReportsService } from "../reporting/reports.service";
import { LlmService } from "../llm/llm.service";
import { ForumContextService } from "../reporting/forum-context.service";

@Module({
  imports: [TasksModule, PrismaModule],
  providers: [TelegramService, ReportsService, ForumContextService, LlmService],
})
export class TelegramModule {}
