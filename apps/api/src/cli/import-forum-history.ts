import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseForumHistory } from "../reporting/forum-history";
import { forumMessageForStorage } from "../reporting/forum-context";

const usage = "Usage: pnpm forum:import <Telegram Desktop result.json> [--apply]";

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { apply: { type: "boolean" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length !== 1) throw new Error(usage);

  const envFile = resolve(__dirname, "../../../../.env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const source = await readFile(positionals[0], "utf8");
  const { rows, summary } = parseForumHistory(JSON.parse(source.replace(/^\uFEFF/u, "")));
  const configuredChat = process.env.TELEGRAM_FORUM_CHAT_ID?.trim();
  const forumMatches = configuredChat ? configuredChat === summary.chatId : null;
  if (!values.apply) {
    console.log(JSON.stringify({ mode: "dry-run", ...summary, forumMatches }, null, 2));
    return;
  }
  if (forumMatches === false) {
    throw new Error(`Export forum ${summary.chatId} differs from TELEGRAM_FORUM_CHAT_ID. Use the configuration for the exported forum.`);
  }
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("Set DATABASE_URL before importing forum history");

  const { PrismaClient, createPostgresAdapter } = await import("@ordexa/database");
  const db = new PrismaClient({ adapter: createPostgresAdapter(databaseUrl) });
  const now = new Date();
  const batchSize = 500;
  let inserted = 0;
  try {
    for (let offset = 0; offset < rows.length; offset += batchSize) {
      const { count } = await db.forumReportMessage.createMany({
        data: rows.slice(offset, offset + batchSize).map(row => forumMessageForStorage(row, now)),
        skipDuplicates: true,
      });
      inserted += count;
    }
  } finally {
    await db.$disconnect();
  }
  console.log(JSON.stringify({ mode: "apply", ...summary, forumMatches, inserted, duplicates: rows.length - inserted }, null, 2));
}

void main().catch(error => {
  console.error(`Forum import failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
