const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { Bot } = require("grammy");
const { errorFields, configureEventLog, event } = require("../dist/observability/events");
const { traceUpdates, updateFields } = require("../dist/telegram/update-log");

test("nested connect failures expose codes and endpoints without exception text", () => {
  const nested = ["::1", "127.0.0.1"].map(address => Object.assign(new Error("secret DSN"), { code: "EACCES", address, port: 5432, syscall: "connect" }));
  const details = errorFields(new AggregateError(nested, "secret body"), 5432);
  assert.equal(details.errorType, "AggregateError");
  assert.equal(details.codes, "EACCES");
  assert.equal(details.connectTo, "[::1]:5432,127.0.0.1:5432");
  assert.match(details.hint, /PostgreSQL/);
  assert.doesNotMatch(JSON.stringify(details), /secret/);
});

test("concurrent Telegram updates keep independent JSONL traces and omit private text", async t => {
  const dir = await fs.mkdtemp(join(tmpdir(), "ordexa-log-"));
  configureEventLog(dir);
  t.after(async () => {
    configureEventLog("");
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  const bot = new Bot("21:test", { botInfo: { id: 21, username: "test_bot", is_bot: true, first_name: "test" } });
  bot.use(traceUpdates(-123));
  bot.on("message", async ctx => {
    await delay(ctx.update.update_id === 1 ? 10 : 1);
    if (ctx.update.update_id === 2) throw new Error("secret body");
    event("task.reply.saved", { number: 42 });
  });
  async function send(id) {
    try {
      await bot.handleUpdate({ update_id: id, message: { date: 1, chat: { id: -123, type: "supergroup" },
        message_id: id + 10, text: "/task secret body", entities: [{ type: "bot_command", offset: 0, length: 5 }] } });
    } catch (err) {
      event("telegram.update.failed", { ...updateFields(err.ctx), ...errorFields(err.error) }, "error");
    }
  }
  await Promise.all([send(1), send(2)]);
  configureEventLog("");
  const [file] = await fs.readdir(dir);
  let records = [];
  for (let i = 0; i < 30 && records.length < 5; i++) {
    await delay(10);
    const raw = await fs.readFile(join(dir, file), "utf8");
    assert.doesNotMatch(raw, /secret body/);
    records = raw.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  }
  assert.deepEqual(records.filter(r => r.updateId === 1).map(r => r.event), ["telegram.update.received", "task.reply.saved", "telegram.update.finished"]);
  assert.deepEqual(records.filter(r => r.updateId === 2).map(r => r.event), ["telegram.update.received", "telegram.update.failed"]);
  assert.ok(records.every(r => r.command === "task" && r.messageId === r.updateId + 10));
});
