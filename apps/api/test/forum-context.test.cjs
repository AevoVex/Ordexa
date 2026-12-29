const assert = require("node:assert/strict");
const { randomInt } = require("node:crypto");
const { test } = require("node:test");
const { Bot } = require("grammy");
const { PrismaClient, createPostgresAdapter } = require("@ordexa/database");
const { LlmService } = require("../dist/llm/llm.service");
const { ForumContextService } = require("../dist/reporting/forum-context.service");
const { ReportsService } = require("../dist/reporting/reports.service");
const { trackForumContext } = require("../dist/telegram/forum-context.middleware");

test("the summary receives in-range context with reply metadata and avoids duplicate journal inputs", async t => {
  const llm = new LlmService({ get: key => ({ LLM_ROUTER_API_KEY: "test", LLM_ROUTER_MODEL: "test-model" })[key] });
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.response_format.json_schema.name, "shift_summary");
    const facts = JSON.parse(body.messages[1].content);
    assert.deepEqual(facts.map(fact => fact.text), ["Станок снова работает", "Ждём инструмент"]);
    assert.equal(facts[0].replyTo, 101);
    assert.equal(facts[0].messageId, 102);
    assert.equal(facts[0].topicId, 7);
    assert.ok(facts.every(fact => !("sourceKey" in fact)));
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
      results: [0], blockers: [], next: [],
    }) } }] });
  });
  const day = "2026-12-28";
  const sourceKey = "telegram:-100:102";
  const sections = await llm.sections({
    items: [],
    entries: [{ day, sourceKey, text: "Станок снова работает" }],
    context: [
      { day, topicId: 7, messageId: 102, replyTo: 101, sourceKey, text: "Станок снова работает",
        facts: [{ kind: "result", excerpt: "Станок снова работает" }] },
      { day, topicId: 7, messageId: 101, sourceKey: "telegram:-100:101", text: "Ждём инструмент" },
    ],
  });
  assert.deepEqual(sections, [{ title: "Результаты", lines: ["Станок снова работает"] }]);
});

test("forum messages are persisted before handling, replay safely and feed reports by date and forum",
  { skip: !process.env.TEST_DATABASE_URL }, async t => {
    const db = new PrismaClient({ adapter: createPostgresAdapter(process.env.TEST_DATABASE_URL) });
    t.after(() => db.$disconnect());
    const id = -randomInt(10000000, 90000000);
    const chat = { id, type: "supergroup", is_forum: true };
    const botInfo = { id: 21, username: "test_bot", is_bot: true, first_name: "Test" };
    const calls = [];
    const llm = {
      enabled: true,
      async extractForumFacts(messages) {
        calls.push(messages);
        return { messages: messages.map(message => ({
          id: message.id,
          facts: [{ kind: "result", excerpt: message.taskNumber ? "Выдуманный результат" : message.text }],
        })) };
      },
    };
    const context = new ForumContextService(db, llm);
    const bot = new Bot("21:test", { botInfo });
    bot.use(trackForumContext(id, context));
    const load = (messageId, chatId = id) => db.forumReportMessage.findUnique({
      where: { chatId_messageId: { chatId: String(chatId), messageId } },
    });
    bot.on("message", async ctx => {
      if (ctx.message.chat.id === id && ctx.message.message_id === 11) assert.ok(await load(11));
    });
    const message = (message_id, fields) => ({
      message_id, date: Date.parse("2026-12-28T07:00:00Z") / 1000, chat, is_topic_message: true,
      message_thread_id: 7, from: { id: 22, first_name: "Anna", is_bot: false }, ...fields,
    });
    const send = msg => bot.handleUpdate({ update_id: msg.message_id, message: msg });
    const prior = message(10, { date: Date.parse("2026-12-27T20:59:00Z") / 1000, text: "До периода" });
    const result = message(11, { text: "Собрали 80 штук", reply_to_message: prior });
    const comment = message(12, { text: "/comment@test_bot 42 Ждём оснастку" });
    await send(prior);
    await send(result);
    await send(result);
    await send(comment);
    await send(message(13, { text: "/help" }));
    await send(message(14, { text: "Другой форум", chat: { ...chat, id: id - 1 } }));
    await send(message(15, { text: "Сообщение бота", from: botInfo }));
    await context.capture({ chatId: String(id - 1), topicId: 7, messageId: 16, sentAt: new Date("2026-12-28T08:00:00Z"),
      data: { author: "Test", text: "Контекст другого форума" } });
    assert.equal(await db.forumReportMessage.count({ where: { chatId: String(id) } }), 3);
    assert.equal(await load(14, id - 1), null);
    assert.equal((await load(11)).data.replyTo, 10);
    assert.equal((await load(12)).data.taskNumber, 42);
    assert.equal((await load(12)).data.text, "Ждём оснастку");

    await context.analyzePending(String(id));
    await context.analyzePending(String(id));
    assert.equal(calls.length, 1);
    assert.ok(calls[0].every(message => !("author" in message) && !("telegramId" in message)));
    assert.deepEqual((await load(11)).analysis, { version: 1, facts: [{ kind: "result", excerpt: "Собрали 80 штук" }] });
    assert.equal((await load(12)).analysis, null);
    assert.ok((await load(12)).analyzeAfter > new Date());

    const report = await new ReportsService(db).collect(id, "day", "2026-12-28");
    assert.deepEqual(report.context.map(message => message.messageId), [11, 12]);
    assert.equal(report.entries.length, 0);
    assert.equal(report.context[0].facts[0].excerpt, "Собрали 80 штук");
  });
