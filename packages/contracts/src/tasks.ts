import { z } from "zod";

export const taskStatusSchema = z.enum([
  "BACKLOG", "TODO", "IN_PROGRESS", "BLOCKED", "REVIEW", "DONE", "CANCELLED",
]);
export const taskNumberSchema = z.int32().positive();
export const telegramIdSchema = z.string().regex(/^[1-9]\d{0,15}$/);
export const displayNameSchema = z.string().trim().min(1).max(256);
const taskTitleSchema = z.string().trim().min(1).max(160);
const taskDescriptionSchema = z.string().trim().min(1).max(8192);

export const taskPersonInputSchema = z.strictObject({
  telegramId: telegramIdSchema,
  displayName: displayNameSchema.optional(),
});
const taskPersonSchema = z.object({
  telegramId: telegramIdSchema,
  displayName: displayNameSchema.nullable(),
});

export const createTaskSchema = z.strictObject({
  title: taskTitleSchema,
  description: taskDescriptionSchema.optional(),
  status: taskStatusSchema.optional(),
});

export const updateTaskSchema = z.strictObject({
  title: taskTitleSchema.optional(),
  description: taskDescriptionSchema.nullable().optional(),
  status: taskStatusSchema.optional(),
}).refine((value) => Object.values(value).some((field) => field !== undefined), "Provide at least one field");

export const taskSchema = z.object({
  id: z.uuid(),
  number: taskNumberSchema,
  title: taskTitleSchema,
  description: taskDescriptionSchema.nullable(),
  status: taskStatusSchema,
  assignees: z.array(taskPersonSchema),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const taskPageQuerySchema = z.strictObject({
  before: taskNumberSchema.optional(),
  limit: z.int32().min(1).max(100).default(20),
});
export const taskListQuerySchema = taskPageQuerySchema.extend({
  status: taskStatusSchema.optional(),
});
export const taskPageSchema = z.object({
  items: z.array(taskSchema),
  nextBefore: taskNumberSchema.nullable(),
});

export const createTaskCommentSchema = z.strictObject({
  text: z.string().trim().min(1).max(8192),
  author: taskPersonInputSchema,
});
export const taskCommentSchema = z.object({
  id: taskNumberSchema,
  text: createTaskCommentSchema.shape.text,
  author: taskPersonSchema,
  createdAt: z.iso.datetime(),
});
export const taskCommentPageSchema = z.object({
  items: z.array(taskCommentSchema),
  nextBefore: taskNumberSchema.nullable(),
});

export type TaskStatus = z.infer<typeof taskStatusSchema>;
export type Task = z.infer<typeof taskSchema>;
export type CreateTask = z.infer<typeof createTaskSchema>;
export type UpdateTask = z.infer<typeof updateTaskSchema>;
export type TaskPersonInput = z.infer<typeof taskPersonInputSchema>;
export type TaskPageQuery = z.infer<typeof taskPageQuerySchema>;
export type TaskListQuery = z.infer<typeof taskListQuerySchema>;
export type TaskPage = z.infer<typeof taskPageSchema>;
export type CreateTaskComment = z.infer<typeof createTaskCommentSchema>;
export type TaskComment = z.infer<typeof taskCommentSchema>;
export type TaskCommentPage = z.infer<typeof taskCommentPageSchema>;
