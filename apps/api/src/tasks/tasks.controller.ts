import { applyDecorators, BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiOkResponse, ApiQuery, ApiServiceUnavailableResponse, ApiTags, ApiUnauthorizedResponse } from "@nestjs/swagger";
import type { SchemaObject } from "@nestjs/swagger";
import {
  createTaskCommentSchema,
  createTaskSchema,
  displayNameSchema,
  taskCommentPageSchema,
  taskCommentSchema,
  taskListQuerySchema,
  taskNumberSchema,
  taskPageQuerySchema,
  taskPageSchema,
  taskSchema,
  taskStatusSchema,
  assigneeKeySchema,
  updateTaskSchema,
} from "@ordexa/contracts";
import { z } from "zod";
import { TasksApiGuard } from "./tasks-api.guard";
import { TasksService } from "./tasks.service";

const routeNumberSchema = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(taskNumberSchema);
const pageQueryFields = { before: routeNumberSchema.optional(), limit: routeNumberSchema.optional() };
const assignmentBodySchema = z.strictObject({ displayName: displayNameSchema.optional() });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new BadRequestException(result.error.issues.map(({ path, message }) => [path.join("."), message].filter(Boolean).join(" ")));
  }
  return result.data;
}

function openApi(schema: z.ZodType): SchemaObject {
  return schema.toJSONSchema({ target: "openapi-3.0" }) as SchemaObject;
}

function ApiPageQuery(): MethodDecorator {
  return applyDecorators(
    ApiQuery({ name: "before", required: false, type: Number }),
    ApiQuery({ name: "limit", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } }),
  );
}

@ApiTags("Tasks")
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: "Missing or invalid task API key" })
@ApiServiceUnavailableResponse({ description: "Task API is disabled" })
@UseGuards(TasksApiGuard)
@Controller("tasks")
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Post()
  @ApiBody({ schema: openApi(createTaskSchema) })
  @ApiCreatedResponse({ schema: openApi(taskSchema) })
  create(@Body() body: unknown) {
    return this.tasks.create(parse(createTaskSchema, body));
  }

  @Get()
  @ApiPageQuery()
  @ApiQuery({ name: "status", required: false, enum: taskStatusSchema.options })
  @ApiQuery({ name: "listName", required: false, type: String })
  @ApiOkResponse({ schema: openApi(taskPageSchema) })
  list(@Query() query: unknown) {
    const values = parse(z.strictObject({ ...pageQueryFields, status: taskStatusSchema.optional(), listName: taskListQuerySchema.shape.listName }), query);
    return this.tasks.list(parse(taskListQuerySchema, values));
  }

  @Get(":number")
  @ApiOkResponse({ schema: openApi(taskSchema) })
  get(@Param("number") number: string) {
    return this.tasks.get(parse(routeNumberSchema, number));
  }

  @Patch(":number")
  @ApiBody({ schema: openApi(updateTaskSchema) })
  @ApiOkResponse({ schema: openApi(taskSchema) })
  update(@Param("number") number: string, @Body() body: unknown) {
    return this.tasks.update(parse(routeNumberSchema, number), parse(updateTaskSchema, body));
  }

  @Put(":number/assignees/:telegramId")
  @ApiBody({ schema: openApi(assignmentBodySchema), required: false })
  @ApiOkResponse({ schema: openApi(taskSchema) })
  assign(@Param("number") number: string, @Param("telegramId") telegramId: string, @Body() body: unknown) {
    const key = parse(assigneeKeySchema, telegramId);
    const details = parse(assignmentBodySchema, body ?? {});
    const person = key.startsWith("@") ? { username: key } : { ...details, telegramId: key };
    return this.tasks.assign(parse(routeNumberSchema, number), person);
  }

  @Delete(":number/assignees/:telegramId")
  @ApiOkResponse({ schema: openApi(taskSchema) })
  unassign(@Param("number") number: string, @Param("telegramId") telegramId: string) {
    return this.tasks.unassign(parse(routeNumberSchema, number), parse(assigneeKeySchema, telegramId));
  }

  @Post(":number/comments")
  @ApiBody({ schema: openApi(createTaskCommentSchema) })
  @ApiCreatedResponse({ schema: openApi(taskCommentSchema) })
  comment(@Param("number") number: string, @Body() body: unknown) {
    return this.tasks.addComment(parse(routeNumberSchema, number), parse(createTaskCommentSchema, body));
  }

  @Get(":number/comments")
  @ApiPageQuery()
  @ApiOkResponse({ schema: openApi(taskCommentPageSchema) })
  comments(@Param("number") number: string, @Query() query: unknown) {
    const values = parse(z.strictObject(pageQueryFields), query);
    return this.tasks.listComments(parse(routeNumberSchema, number), parse(taskPageQuerySchema, values));
  }
}
