const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Logger } = require("@nestjs/common");
const { LlmService } = require("../dist/llm/llm.service");
const { extractTasks } = require("../dist/llm/structure");

test("Router structured outputs use local validation and a fixed report template", async t => {
  const config = { LLM_ROUTER_API_KEY: "test", LLM_ROUTER_MODEL: "test-model" };
  const llm = new LlmService({ get: key => config[key] });
  const timeout = t.mock.method(AbortSignal, "timeout", () => new AbortController().signal);
  let answer;
  const transport = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://llm-router.org/v1/chat/completions");
    const body = JSON.parse(options.body);
    assert.equal(body.model, "test-model");
    assert.equal(body.max_tokens, 16_000);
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
  assert.deepEqual(timeout.mock.calls.at(-1).arguments, [15_000]);
  answer = { work: [{ title: "Разборка полуфабрикатов", status: "DONE", assignment: null,
    update: { id: 0, excerpt: "Разобрали 80 штук." }, outcome: "Разобрано 80 полуфабрикатов." }] };
  assert.deepEqual(await llm.productionDetails([{ id: 0, day: "2026-12-25", text: "Разобрали 80 штук." }]), answer);
  assert.deepEqual(timeout.mock.calls.at(-1).arguments, [60_000]);
  answer = { invalid: true };
  assert.deepEqual(await llm.sections(facts), []);
  transport.mock.mockImplementation(async () => new Response(null, { status: 429 }));
  assert.equal(await llm.classify(text, false), undefined);
  config.LLM_ROUTER_API_KEY = "";
  const calls = transport.mock.callCount();
  assert.deepEqual(await llm.sections(facts), []);
  assert.equal(transport.mock.callCount(), calls);
});

test("LLM events correlate requests and record safe HTTP, usage and fallback metadata", async t => {
  const lines = [];
  t.mock.method(Logger.prototype, "log", line => lines.push(line));
  t.mock.method(Logger.prototype, "warn", line => lines.push(line));
  const config = { LLM_ROUTER_API_KEY: "private-token", LLM_ROUTER_MODEL: "test-model" };
  const llm = new LlmService({ get: key => config[key] });
  const transport = t.mock.method(globalThis, "fetch", async () => Response.json({
    choices: [{ finish_reason: "stop", message: { content: '{"status":"BLOCKED","private":"model-output"}' } }],
    usage: { prompt_tokens: 120, completion_tokens: 6, total_tokens: 126 },
  }));
  assert.equal(await llm.replyStatus("private-message"), undefined);
  transport.mock.mockImplementation(async () => Response.json({
    choices: [{ finish_reason: "stop", message: { content: '{"status":"DONE"}' } }],
    usage: { prompt_tokens: 42, completion_tokens: 5, total_tokens: 47 },
  }));
  assert.equal(await llm.replyStatus("private-message"), "DONE");
  transport.mock.mockImplementation(async () => new Response("private-provider-error", { status: 429 }));
  await llm.replyStatus("private-message");
  transport.mock.mockImplementation(async () => { throw new DOMException("private-timeout", "TimeoutError"); });
  await llm.replyStatus("private-message");

  assert.doesNotMatch(lines.join("\n"), /private-|model-output/);
  const records = lines.map(line => JSON.parse(line));
  const starts = records.filter(record => record.event === "llm.request");
  assert.equal(starts.length, 4);
  assert.equal(new Set(starts.map(record => record.llmRequestId)).size, 4);
  const traces = starts.map(start => records.filter(record => record.llmRequestId === start.llmRequestId));
  assert.deepEqual(traces.map(trace => trace.map(record => record.event)), [
    ["llm.request", "llm.response", "llm.fallback"],
    ["llm.request", "llm.response", "llm.validated"],
    ["llm.request", "llm.response", "llm.fallback"],
    ["llm.request", "llm.fallback"],
  ]);
  assert.equal(traces[0].at(-1).reason, "schema_mismatch");
  const success = traces[1].at(-1);
  assert.equal(success.httpStatus, 200);
  assert.equal(success.finishReason, "stop");
  assert.deepEqual([success.promptTokens, success.completionTokens, success.totalTokens], [42, 5, 47]);
  assert.ok(success.durationMs >= 0);
  assert.equal(traces[2].at(-1).httpStatus, 429);
  assert.equal(traces[2].at(-1).reason, "http_error");
  assert.equal(traces[3].at(-1).reason, "timeout");
});
