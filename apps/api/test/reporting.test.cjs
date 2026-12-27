const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomInt } = require("node:crypto");
const { Bot } = require("grammy");
const { PrismaClient, createPostgresAdapter } = require("@ordexa/database");
const { ReportsService } = require("../dist/reporting/reports.service");
const { duePublications, holidays, periodStart } = require("../dist/reporting/calendar");
const { publishDue, registerReportCommands } = require("../dist/reporting/telegram-reports");

test("Moscow shifts, transferred holidays and overlapping reporting periods", async () => {
  const off = await holidays(2026);
  assert.equal(off.size, 118);
  const due = (day, hour, minute) => duePublications(day, hour * 60 + minute, off);
  assert.deepEqual(due("2026-12-24", 16, 39), []);
  assert.deepEqual(due("2026-12-24", 16, 40), ["reminder"]);
  assert.deepEqual(due("2026-12-24", 16, 55), ["day"]);
  assert.deepEqual(due("2026-12-25", 15, 40), ["reminder"]);
  assert.deepEqual(due("2026-12-25", 15, 55), ["day", "week"]);
  assert.deepEqual(due("2026-07-31", 15, 55), ["day", "week", "month"]);
  assert.deepEqual(due("2026-12-30", 16, 55), ["day", "month"]);
  assert.deepEqual(due("2026-12-31", 16, 55), []);
  const next = await holidays(2027);
  assert.equal(next.size, 118);
  assert.deepEqual(duePublications("2027-02-20", 1015, next), ["day"]);
  assert.equal(periodStart("week", "2027-01-03"), "2026-12-28");
});

test("report commands, PDF generation and durable scheduled publication", { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const db = new PrismaClient({ adapter: createPostgresAdapter(process.env.TEST_DATABASE_URL) });
  t.after(() => db.$disconnect());
  const reports = new ReportsService(db);
  const id = -randomInt(10000000, 90000000);
  const chat = { id, type: "supergroup", is_forum: true };
  const bot = new Bot("21:test", { botInfo: { id: 21, username: "test_bot", is_bot: true, first_name: "Test" } });
  registerReportCommands(bot, reports, id);
  const calls = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload });
    return { ok: true, result: true };
  });
  const day = "2026-12-25";
  await db.task.create({ data: { title: "Тест смены", planDate: day, status: "DONE", sourceKey: `telegram:${id}:1` } });
  await db.shiftReport.create({ data: { scope: `${id}:12`, day, messageId: 2, author: "Смена", text: "Работы завершены", photoFileId: "test" } });
  const run = text => bot.handleUpdate({ update_id: 1, message: { date: Date.parse(day) / 1000, message_id: 10,
    chat, message_thread_id: 12, is_topic_message: true, text, entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }] } });
  await run("/report");
  assert.match(calls.at(-1).payload.text, /Готово: 1/);
  assert.match(calls.at(-1).payload.text, /Работы завершены/);
  await run("/report_day 24.12.26");
  assert.match(calls.at(-1).payload.text, /Задач: 0/);
  for (const command of ["week", "month", "all"]) {
    await run("/report_" + command);
    const { document, message_thread_id } = calls.at(-1).payload;
    assert.equal(message_thread_id, 12);
    assert.equal(document.filename, `Ordexa-${command}-${day}.pdf`);
    assert.equal(document.fileData.subarray(0, 5).toString(), "%PDF-");
  }
  const initial = calls.length;
  const tick = service => publishDue(bot, service, id, 12, new Date(day + "T12:55:00Z"), error => { throw error; });
  await Promise.all([tick(reports), tick(new ReportsService(db))]);
  await tick(new ReportsService(db));
  assert.deepEqual(calls.slice(initial).map(call => call.method).sort(), ["sendDocument", "sendMessage"]);
});
