const assert = require("node:assert/strict");
const { test } = require("node:test");
const { LlmService } = require("../dist/llm/llm.service");
const { extractTasks } = require("../dist/llm/structure");

test("Router structured outputs use local validation and a fixed report template", async t => {
  const config = { LLM_ROUTER_API_KEY: "test", LLM_ROUTER_MODEL: "test-model" };
  const llm = new LlmService({ get: key => config[key] });
  let answer;
  const transport = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://llm-router.org/v1/chat/completions");
    const body = JSON.parse(options.body);
    assert.equal(body.model, "test-model");
    assert.equal(body.response_format.json_schema.strict, true);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer) } }] });
  });
  const text = "Проверь баки @ivan, затем сложи детали @anna";
  answer = { kind: "tasks", tasks: [
    { title: "Проверить баки", excerpt: "Проверь баки @ivan" }, { title: "Сложить детали", excerpt: "сложи детали @anna" },
  ] };
  const items = extractTasks(text, await llm.classify(text, false), "BACKLOG");
  assert.deepEqual(items.map(i => i.usernames), [["@ivan"], ["@anna"]]);
  answer.tasks[0].excerpt = "выдуманный факт";
  assert.equal(extractTasks(text, answer, "BACKLOG"), undefined);
  answer = { status: "BLOCKED" };
  assert.equal(await llm.replyStatus("Не можем начать, ждём инструмент"), "BLOCKED");
  const facts = { items: [{ day: "2026-12-25", number: 1, title: "Проверить баки", status: "TODO" }],
    entries: [{ day: "2026-12-25", text: "Разобрали 80 штук." }] };
  answer = { results: [0, 1, 999], blockers: [], next: [0] };
  assert.deepEqual(await llm.sections(facts), [
    { title: "Результаты", lines: ["Разобрали 80 штук."] },
    { title: "Следующие шаги", lines: ["#1 Проверить баки"] },
  ]);
  answer = { invalid: true };
  assert.deepEqual(await llm.sections(facts), []);
  transport.mock.mockImplementation(async () => new Response(null, { status: 429 }));
  assert.equal(await llm.classify(text, false), undefined);
  config.LLM_ROUTER_API_KEY = "";
  const calls = transport.mock.callCount();
  assert.deepEqual(await llm.sections(facts), []);
  assert.equal(transport.mock.callCount(), calls);
});
