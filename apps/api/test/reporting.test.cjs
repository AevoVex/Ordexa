const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomInt } = require("node:crypto");
const { Bot } = require("grammy");
const { PrismaClient, createPostgresAdapter } = require("@ordexa/database");
const { ReportsService } = require("../dist/reporting/reports.service");
const { formatDailyReport } = require("../dist/reporting/daily-report");
const { productionReport, productionSources, productionModelBatches } = require("../dist/reporting/production-report");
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

test("daily reports group tasks, preserve distinct notes and escape Telegram HTML", async () => {
  const data = {
    to: "28.12.2026",
    items: [
      { number: 9, title: "Навести порядок", status: "DONE" },
      { number: 10, title: "Разобрать <борта>", status: "IN_PROGRESS" },
      { number: 11, title: "Проверить стеллажи", status: "BLOCKED" },
      { number: 12, title: "Составить табель", status: "TODO" },
      { number: 13, title: "Согласование", status: "CANCELLED" },
    ],
    entries: [{ text: "Ждём детали & инструмент", photo: true }],
  };
  const sections = [
    { title: "Результаты", lines: ["#9 Навести порядок"] },
    { title: "Следующие шаги", lines: ["#10 Разобрать <борта>", "#10 Уточнить срок поставки"] },
  ];
  const service = new ReportsService(undefined, { sections: async () => sections });
  service.collect = async () => data;
  const calls = [];
  await service.publish({ sendMessage: async (...args) => calls.push(args) }, -100123, 12, "day", "2026-12-28");
  assert.equal(calls.length, 1);
  const [, message, options] = calls[0];
  assert.deepEqual(options, { message_thread_id: 12, parse_mode: "HTML", link_preview_options: { is_disabled: true } });
  assert.match(message, /Дневной отчёт<\/b> · 28\.12\.2026/);
  assert.match(message, /Задач: <b>5<\/b> · Открыто: <b>3<\/b>/);
  assert.match(message, /Готово: <b>1<\/b> · Отменено: <b>1<\/b>/);
  assert.match(message, /Выполнено<\/b>\n• <b>#9<\/b> Навести порядок/);
  assert.match(message, /Заблокировано · 1<\/b>\n• <b>#11<\/b>/);
  assert.match(message, /В работе · 1<\/b>\n• <b>#10<\/b> Разобрать &lt;борта&gt;/);
  assert.match(message, /Записей: <b>1<\/b> · Фото: <b>1<\/b>/);
  assert.match(message, /Следующие шаги<\/b>\n• #10 Уточнить срок поставки/);
  assert.equal(message.match(/Навести порядок/g).length, 1);
  assert.equal(message.match(/Разобрать/g).length, 1);
  assert.match(formatDailyReport(data, sections.slice(0, 1)), /Ждём детали &amp; инструмент/);

  const large = {
    to: data.to,
    entries: [],
    items: Array.from({ length: 20 }, (_, i) => ({ number: i + 1, title: "<&>😀".repeat(100), status: i < 10 ? "DONE" : "TODO" })),
  };
  const manySections = Array.from({ length: 3 }, (_, i) => ({
    title: "Примечания", lines: [`${i}A ${"&".repeat(200)}`, `${i}B ${"<".repeat(200)}`],
  }));
  const longReport = formatDailyReport(large, manySections);
  assert.match(longReport, /Ещё выполнено: 6/);
  assert.match(longReport, /Ещё открытых: 3/);
  const rendered = longReport.replace(/<\/?b>/g, "").replace(/&(?:lt|gt|amp);/g, "x");
  assert.ok(rendered.length <= 4096);
});

test("production reports reconcile assignments with sourced outcomes and keep database statuses authoritative", () => {
  const day = "2026-12-24";
  const message = (messageId, text, replyTo) => ({ day, messageId, topicId: 7, text, replyTo, sourceKey: `telegram:7:${messageId}` });
  const data = {
    fromDay: "2026-12-15", toDay: "2026-12-25",
    items: [
      { day, number: 1, title: "Уборка линии", status: "DONE", planned: true },
      { day, number: 2, title: "Проверка креплений", status: "REVIEW", planned: true, sourceKey: "telegram:7:1:item:1" },
      { day, number: 3, title: "Перевезти поддоны", status: "CANCELLED", planned: true },
    ],
    entries: [{ day, sourceKey: "telegram:7:4", text: "Промаркировали 8 ячеек." }],
    context: [
      message(1, "Проверить крепления."),
      message(2, "Задачи на смену:\n1. Проверить оснастку.\n2. Подготовить тару.\n3. Проверить сканеры."),
      message(3, "1. Готово.\n2. В работе.", 2),
      message(4, "Промаркировали 8 ячеек."),
      message(5, "Да, хорошо."),
      message(6, "Не устранили неисправность конвейера."),
      message(7, "3. В работе будет с 13:00.", 2),
      message(8, "Запасные борта разобрали?"),
      message(9, "Очистили 3 станции."),
    ],
  };
  const [input] = productionModelBatches(productionSources(data));
  assert.deepEqual(input.map(row => row.messageId), [2, 3, 4, 6, 7, 8, 9]);
  const evidence = (messageId, excerpt) => ({ id: input.find(row => row.messageId === messageId).id, excerpt });
  const first = evidence(2, "1. Проверить оснастку.");
  const second = evidence(2, "2. Подготовить тару.");
  const work = [
    { title: "Проверка оснастки", status: "UNCONFIRMED", assignment: first, update: null, outcome: "" },
    { title: "Проверка оснастки", status: "DONE", assignment: first, update: evidence(3, "1. Готово."), outcome: "Пункт 1 выполнен." },
    { title: "Подготовка тары", status: "DONE", assignment: second, update: evidence(3, "1. Готово."), outcome: "Тара подготовлена." },
    { title: "Подготовка тары", status: "IN_PROGRESS", assignment: second, update: evidence(3, "2. В работе."), outcome: "" },
    { title: "Проверка сканеров", status: "IN_PROGRESS", assignment: evidence(2, "3. Проверить сканеры."),
      update: evidence(7, "3. В работе"), outcome: "" },
    { title: "Маркировка ячеек хранения", status: "DONE", assignment: null, update: evidence(4, "Промаркировали 8 ячеек."), outcome: "Промаркировано 8 ячеек." },
    { title: "Ремонт конвейера", status: "DONE", assignment: null, update: evidence(6, "устранили неисправность конвейера"), outcome: "" },
    { title: "Разборка запасных бортов", status: "DONE", assignment: null, update: evidence(8, "Запасные борта разобрали"), outcome: "" },
    { title: "Очистка станций", status: "DONE", assignment: null, update: evidence(9, "Очистили 3 станции."), outcome: "Очищено 12 станций." },
    { title: "Выдуманная работа", status: "DONE", assignment: null, update: evidence(4, "Промаркировано 20 ячеек."), outcome: "" },
  ];
  const report = productionReport(data, [{ input, result: { work } }, { input }], "Участок A");
  assert.deepEqual(report.plan, { count: 2, done: 1 });
  assert.deepEqual(report.done.map(row => row.title).sort(), ["Проверка оснастки", "Уборка линии"]);
  assert.ok(report.done.every(row => row.outcome === ""));
  assert.deepEqual(report.open.map(row => [row.title, row.status]).sort(), [
    ["Подготовка тары", "IN_PROGRESS"], ["Проверка креплений", "REVIEW"], ["Проверка сканеров", "UNCONFIRMED"],
  ]);
  assert.deepEqual(report.cancelled.map(row => row.number), [3]);
  assert.deepEqual(report.additional.map(row => [row.title, row.outcome]), [
    ["Маркировка ячеек хранения", "Промаркировано 8 ячеек."], ["Очистка станций", ""],
  ]);
  assert.equal(report.unreconciledBatches, 1);

  const distant = Array.from({ length: 14 }, (_, id) => ({ id, messageId: id + 50, day, text: "Проверить крепления" }));
  distant.at(-1).replyTo = distant[0].messageId;
  assert.equal(productionModelBatches(distant)[1][0].contextOnly, true);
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
  assert.match(calls.at(-1).payload.text, /Готово: <b>1<\/b>/);
  assert.match(calls.at(-1).payload.text, /Работы завершены/);
  await run("/report_day 24.12.26");
  assert.match(calls.at(-1).payload.text, /Задач: <b>0<\/b>/);
  for (const command of ["week", "month", "all"]) {
    await run("/report_" + command);
    const { document, message_thread_id } = calls.at(-1).payload;
    assert.equal(message_thread_id, 12);
    assert.equal(document.filename, `Ordexa-${command}-${day}.pdf`);
    assert.equal(document.fileData.subarray(0, 5).toString(), "%PDF-");
  }
  await run("/report_period 15.12.2026 25.12.2026");
  const ranged = calls.at(-1).payload;
  assert.equal(ranged.document.filename, "Ordexa-period-2026-12-15-2026-12-25.pdf");
  assert.equal(ranged.message_thread_id, 12);
  assert.equal((ranged.document.fileData.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length, 1);
  await run("/report_period 25.12.2026 15.12.2026");
  assert.match(calls.at(-1).payload.text, /две даты по порядку/);
  const initial = calls.length;
  const tick = service => publishDue(bot, service, id, 12, new Date(day + "T12:55:00Z"), error => { throw error; });
  await Promise.all([tick(reports), tick(new ReportsService(db))]);
  await tick(new ReportsService(db));
  assert.deepEqual(calls.slice(initial).map(call => call.method).sort(), ["sendDocument", "sendMessage"]);
});
