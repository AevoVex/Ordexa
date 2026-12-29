import { z } from "zod";

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => value === "" ? undefined : value, schema.optional());

const environmentSchema = z.object({
  ORDEXA_LOG_DIR: z.string().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  LLM_ROUTER_API_KEY: optional(z.string().trim().min(1)),
  LLM_ROUTER_MODEL: z.string().trim().min(1).default("deepseek-v4-flash"),
  REPORT_AREA_NAME: optional(z.string().trim().min(1).max(100)),
  TASKS_API_KEY: optional(z.string().min(32).regex(/^\S+$/)),
  TELEGRAM_BOT_TOKEN: optional(z.string().regex(/^\d+:[\w-]+$/)),
  TELEGRAM_FORUM_CHAT_ID: optional(
    z.string().regex(/^-\d+$/, "Use the negative Bot API message.chat.id of the forum").transform(Number).pipe(z.int().negative()),
  ),
  TELEGRAM_INBOX_TOPIC_ID: optional(
    z.string().regex(/^\d+$/).transform(Number).pipe(z.int().positive()),
  ),
}).refine(({ TELEGRAM_BOT_TOKEN, TELEGRAM_FORUM_CHAT_ID, TELEGRAM_INBOX_TOPIC_ID }) => {
  if (TELEGRAM_BOT_TOKEN) return TELEGRAM_FORUM_CHAT_ID !== undefined;
  return TELEGRAM_FORUM_CHAT_ID === undefined && TELEGRAM_INBOX_TOPIC_ID === undefined;
}, {
  path: ["TELEGRAM_BOT_TOKEN"],
  message: "Set TELEGRAM_BOT_TOKEN and TELEGRAM_FORUM_CHAT_ID together before enabling Telegram",
});

export type Environment = z.infer<typeof environmentSchema>;

export function validateEnvironment(values: Record<string, unknown>): Environment {
  return environmentSchema.parse(values);
}
