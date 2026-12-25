import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module";
import { TasksApiGuard } from "./tasks-api.guard";
import { TasksController } from "./tasks.controller";
import { TasksService } from "./tasks.service";

@Module({
  imports: [PrismaModule],
  controllers: [TasksController],
  providers: [TasksApiGuard, TasksService],
  exports: [TasksService],
})
export class TasksModule {}
