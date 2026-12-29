const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomInt } = require("node:crypto");
const { Bot } = require("grammy");
const { PrismaClient, createPostgresAdapter } = require("@ordexa/database");
const { TasksService } = require("../dist/tasks/tasks.service");
const { registerForumHandlers } = require("../dist/telegram/forum.handlers");

test("Telegram sends the same help for commands, direct greetings and joining the configured forum", async () => {
  const chat = { id: -10012345, type: "supergroup", is_forum: true };
  const botInfo = { id: 20, is_bot: true, username: "ordexa_bot", first_name: "Ordexa" };
  const member = { id: 21, first_name: "Anna", is_bot: false };
  const bot = new Bot("20:test", { botInfo });
  const calls = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload });
    return { ok: true, result: true };
  });
  registerForumHandlers(bot, {}, chat.id);

  let id = 0;
  const send = fields => bot.handleUpdate({ update_id: ++id, message: {
    message_id: id, date: 1, chat, from: member, is_topic_message: true, message_thread_id: 12, ...fields,
  } });
  const command = text => ({ text, entities: [{ type: "bot_command", offset: 0, length: text.length }] });
  await send(command("/help@ordexa_bot"));
  const help = calls.at(-1).payload.text;
  for (const name of ["newtask", "task", "today", "tasks", "backlog", "edit", "assign", "unassign", "comment",
    "comments", "report", "report_day", "reports", "report_week", "report_month", "report_all", "clear_backlog"]) {
    assert.ok(help.includes(`/${name}`), `Missing /${name}`);
  }
  assert.match(help, /1\. Готово\n2\. В работе/);
  assert.equal(calls[0].payload.parse_mode, "HTML");
  assert.equal(calls[0].payload.message_thread_id, 12);
  assert.equal(calls[0].payload.reply_markup.inline_keyboard[0][0].callback_data, "ordexa:forum-info");

  await send(command("/ordexa"));
  await send({ text: "Привет, @ordexa_bot!" });
  await send({ new_chat_members: [member, botInfo], is_topic_message: undefined });
  const privateChat = { id: member.id, type: "private" };
  await send({ ...command("/start"), chat: privateChat, is_topic_message: undefined });
  await send({ text: "Добрый день!", chat: privateChat, is_topic_message: undefined });
  assert.equal(calls.length, 6);
  assert.ok(calls.every(({ method, payload }) => method === "sendMessage" && payload.text === help));
  assert.equal(calls[3].payload.message_thread_id, undefined);
  assert.equal(calls[4].payload.reply_markup, undefined);

  await send({ text: "Привет!" });
  await send({ text: "Привет, @another_bot!" });
  await send({ new_chat_members: [member] });
  await send({ ...command("/help"), chat: { ...chat, id: -10098765 } });
  await send({ new_chat_members: [botInfo], chat: { ...chat, id: -10098765 } });
  assert.equal(calls.length, 6);
});

// Run after building and applying migrations to a disposable PostgreSQL database.
test("Telegram list, inline card replies and photo reports", { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const db = new PrismaClient({ adapter: createPostgresAdapter(process.env.TEST_DATABASE_URL) });
  t.after(() => db.$disconnect());
  const tasks = new TasksService(db);
  const chat = { id: -randomInt(1000000, 1000000000), type: "supergroup", is_forum: true };
  const botInfo = { id: 20, is_bot: true, username: "ordexa_bot", first_name: "Ordexa" };
  const bot = new Bot("20:test", { botInfo });
  const calls = [];
  let admins = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload });
    if (method === "getChatAdministrators") return { ok: true, result: admins };
    return { ok: true, result: true };
  });
  const llm = { enabled: false };
  registerForumHandlers(bot, tasks, chat.id, 12, llm);
  const message = (id, fields) => ({
    message_id: id, date: 1, chat, is_topic_message: true, message_thread_id: 12,
    from: { id: 21, first_name: "Anna", is_bot: false }, ...fields,
  });
  const send = msg => bot.handleUpdate({ update_id: msg.message_id, message: msg });
  const photo = file_id => [{ file_id, file_unique_id: file_id, width: 100, height: 100 }];
  const source = message(1, { photo: photo("original"), caption: "Список: Монтаж\n1. Принять @Anna\n2. Сверить @Ivan" });
  await send(source);
  assert.equal(calls.length, 2);
  const card = message(3, { ...calls[0].payload, from: botInfo, photo: photo("original") });
  const number = Number(card.reply_markup.inline_keyboard[0][0].callback_data.split(":")[2]);
  const task = await tasks.get(number);
  assert.deepEqual(task.assignees, [{ username: "@anna" }]);
  assert.equal(task.title, "Принять");
  assert.equal(task.listName, "Монтаж");
  assert.equal(task.photoFileId, "original");
  await bot.handleUpdate({ update_id: 100, callback_query: {
    id: "test-callback", from: source.from, message: card, data: `ordexa:status:${number}:IN_PROGRESS`, chat_instance: "test",
  } });
  assert.equal(calls.at(-1).method, "editMessageCaption");
  assert.equal((await tasks.get(number)).status, "IN_PROGRESS");
  await send(message(4, { text: "готово", reply_to_message: source }));
  assert.match(calls.at(-1).payload.text, /несколько задач/);
  assert.equal((await tasks.get(number)).status, "IN_PROGRESS");
  await send(message(5, { photo: photo("progress"), reply_to_message: card }));
  assert.equal((await tasks.get(number)).status, "IN_PROGRESS");
  const done = message(6, { photo: photo("finished"), caption: "Список: Приёмка\nВыполнено! @Oleg", reply_to_message: card });
  await send(done);
  assert.equal((await tasks.get(number)).status, "DONE");
  assert.equal((await tasks.get(number)).listName, "Приёмка");
  assert.deepEqual((await tasks.get(number)).assignees, [{ username: "@anna" }, { username: "@oleg" }]);
  await tasks.update(number, { status: "REVIEW" });
  await send(done);
  assert.equal((await tasks.get(number)).status, "REVIEW");
  const { items } = await tasks.listComments(number, { limit: 5 });
  assert.deepEqual(items.map(item => item.photoFileId), ["finished", "progress"]);
  assert.equal(items[0].author.telegramId, "21");
  await send(message(7, { text: `/comments ${number}`, entities: [{ type: "bot_command", offset: 0, length: 9 }] }));
  assert.deepEqual(calls.slice(-2).map(call => call.payload.photo), ["finished", "progress"]);

  const single = message(8, { text: "Закупить детали @Anna" });
  await send(single);
  await send(message(9, { text: "готово", reply_to_message: single }));
  const [singleNumber] = await tasks.findMessageTasks(`telegram:${chat.id}:8`);
  assert.equal((await tasks.get(singleNumber)).status, "DONE");

  const dayMessage = (id, day, fields) => message(id, { date: Date.parse(`2026-12-${day}T15:00:00Z`) / 1000, ...fields });
  const plan = dayMessage(20, 23, { text: "Задачи на 24.12.2026\n1. Навести порядок\n2. Дозаполнить баки\n3. Очистить втулки\n4. Разобрать борта\n5. Продолжить обучение\n6. Разобрать ошибки\nна станциях\n7. Освоить манипулятор @max" });
  await send(plan);
  const summary = dayMessage(21, 23, { ...calls.at(-1).payload, from: botInfo });
  const continuation = dayMessage(22, 23, { text: "8. Пропускать ложемент без операций" });
  await send(continuation);
  await send(continuation);
  await send(dayMessage(23, 23, { text: "🤝" }));
  const scope = `${chat.id}:12`;
  const planRows = () => db.task.findMany({ where: { planScope: scope, planDate: "2026-12-24" }, orderBy: { planItem: "asc" } });
  assert.deepEqual((await planRows()).map(row => row.planItem), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.match((await planRows())[5].description, /на станциях/);
  await send(dayMessage(24, 24, { text: "1. В работе\n9. Готово", reply_to_message: plan }));
  assert.match(calls.at(-1).payload.text, /нет пункта 9/);
  assert.equal((await planRows())[0].status, "TODO");
  const morning = dayMessage(25, 24, { text: "1. В работе\n2. Готово\n3. В работе\n4. В работе\n5. С 9:30\n6. С 9:30\n7. В процессе\n8. Умеем", reply_to_message: plan });
  await send(morning);
  await send(morning);
  const rows = await planRows();
  assert.deepEqual(rows.map(row => row.status), ["IN_PROGRESS", "DONE", "IN_PROGRESS", "IN_PROGRESS", "TODO", "TODO", "IN_PROGRESS", "DONE"]);
  const notes = await tasks.listComments(rows[4].number, { limit: 5 });
  assert.deepEqual(notes.items.map(note => note.text), ["С 9:30"]);
  await send(dayMessage(26, 24, { text: "1. Готово", reply_to_message: summary }));
  assert.equal((await planRows())[0].status, "DONE");
  await send(dayMessage(27, 24, { text: "Задачи на 25.12.26\n1. Заполнение баков\n2. Пока все, если что-то придумаю, дополню 😎" }));
  for (let i = 0; i < 3; i++) {
    await send(dayMessage(30 + i, 24, { photo: photo(`album-${i}`), media_group_id: "group1", caption: i === 0 ? "Разобрали 80 штук." : undefined }));
  }
  await send(dayMessage(33, 24, { text: "1. Решили вопрос с электричеством\n2. Наполнение баков." }));
  await send(dayMessage(34, 24, { text: "3. Обучение регулировке оснастки" }));
  assert.equal(await db.task.count({ where: { planScope: scope, planDate: "2026-12-25" } }), 1);
  const reports = await tasks.shiftReports(scope, "2026-12-24");
  assert.equal(reports.length, 5);
  assert.deepEqual(reports.slice(0, 3).map(row => [row.albumId, row.photoFileId]), [["group1", "album-0"], ["group1", "album-1"], ["group1", "album-2"]]);
  await send(dayMessage(35, 24, { text: "/reports 24.12.26", entities: [{ type: "bot_command", offset: 0, length: 8 }] }));
  assert.match(calls.at(-1).payload.text, /Обучение регулировке/);

  const command = (id, text) => dayMessage(id, 24, { text, entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }] });
  await send(command(36, "/today"));
  const today = calls.at(-1).payload.text;
  assert.match(today, /24\.12\.2026/);
  assert.match(today, /🟡 В работе · 3\. Очистить втулки/);
  assert.match(today, /⚪ К выполнению · 5\. Продолжить обучение/);
  assert.doesNotMatch(today, /Дозаполнить баки|25\.12\.2026|Заполнение баков/);
  for (const text of ["Текущие задачи", "Задачи на сегодня?"]) {
    await send(dayMessage(37, 24, { text }));
    assert.equal(calls.at(-1).payload.text, today);
  }
  await send({ ...command(38, "/today"), date: Date.parse("2026-12-24T21:01:00Z") / 1000 });
  assert.match(calls.at(-1).payload.text, /25\.12\.2026/);
  await send(command(39, "/tasks"));
  const page = calls.at(-1).payload.text;
  assert.ok(page.indexOf("25.12.2026") < page.indexOf("24.12.2026"));
  assert.match(page, /✅ Готово/);
  await send(command(40, page.match(/Ещё: (.+)/)[1]));
  assert.match(calls.at(-1).payload.text, /Без даты плана/);
  const backlog = await tasks.create({ title: "Заменить крепления", status: "BACKLOG", listName: "Склад" }, `telegram:${chat.id}:90`);
  const other = await tasks.create({ title: "Другая задача", status: "BACKLOG" }, `telegram:${chat.id}:91`);
  const external = await tasks.create({ title: "Другой форум", status: "BACKLOG" }, `telegram:${chat.id - 1}:91`);
  await send(command(41, "/clear_backlog"));
  assert.match(calls.at(-1).payload.text, /администраторам/);
  assert.equal((await tasks.get(backlog.number)).status, "BACKLOG");
  admins = [{ user: { id: 21 }, status: "administrator" }];
  await send(command(42, "/clear_backlog Склад"));
  assert.equal((await tasks.get(backlog.number)).status, "CANCELLED");
  assert.equal((await tasks.get(other.number)).status, "BACKLOG");
  await send(command(43, "/clear_backlog"));
  assert.equal((await tasks.get(other.number)).status, "CANCELLED");
  assert.equal((await tasks.get(external.number)).status, "BACKLOG");
  assert.equal((await tasks.get(rows[2].number)).status, "IN_PROGRESS");
  llm.enabled = true;
  const excerpt = "проверить баки @ivan";
  const request = dayMessage(50, 25, { text: "Ещё нужно " + excerpt });
  let classified = 0;
  llm.classify = async () => {
    classified++;
    return { kind: "tasks", tasks: [{ title: "Проверить баки", excerpt }] };
  };
  await send(request);
  await send(request);
  assert.equal(classified, 1);
  const [aiNumber] = await tasks.findMessageTasks(`telegram:${chat.id}:50`);
  assert.deepEqual((await tasks.get(aiNumber)).assignees, [{ username: "@ivan" }]);
  llm.replyStatus = async () => "BLOCKED";
  await send(dayMessage(51, 25, { text: "Ждём инструмент, продолжать пока не можем", reply_to_message: request }));
  assert.equal((await tasks.get(aiNumber)).status, "BLOCKED");
  llm.classify = async () => ({ kind: "journal", tasks: [] });
  await send(dayMessage(52, 25, { text: "Разобрали 80 штук." }));
  assert.equal((await tasks.shiftReports(scope, "2026-12-25")).at(-1).text, "Разобрали 80 штук.");

  const taskList = command(60, "/newtask Список: Проверки\n1. Принять\n2. Сверить\n3. Проверить\n4. Собрать");
  await send(taskList);
  const listNumbers = await tasks.findMessageTasks(`telegram:${chat.id}:60`);
  const listStatuses = () => Promise.all(listNumbers.map(async number => (await tasks.get(number)).status));
  assert.equal(listNumbers.length, 4);
  await send(dayMessage(61, 25, { text: "1. Готово\n9. Готово", reply_to_message: taskList }));
  assert.match(calls.at(-1).payload.text, /нет пункта 9/);
  assert.deepEqual(await listStatuses(), ["TODO", "TODO", "TODO", "TODO"]);

  const listReply = dayMessage(62, 25, { text: "1. Готово\n2. В работе\n3. Готово\n4. В работе.", reply_to_message: taskList });
  llm.replyStatus = async () => { throw new Error("Numbered updates must not call the LLM"); };
  await send(listReply);
  assert.match(calls.at(-1).payload.text, /1, 2, 3, 4/);
  assert.deepEqual(await listStatuses(), ["DONE", "IN_PROGRESS", "DONE", "IN_PROGRESS"]);
  await tasks.update(listNumbers[0], { status: "REVIEW" });
  await send(listReply);
  assert.deepEqual(await listStatuses(), ["REVIEW", "IN_PROGRESS", "DONE", "IN_PROGRESS"]);
  assert.equal((await tasks.listComments(listNumbers[0], { limit: 5 })).items.length, 1);

  const sparse = command(63, "/newtask Список: Оснастка\n2. Подготовить\n12. Проверить");
  await send(sparse);
  const [first, second] = await tasks.findMessageTasks(`telegram:${chat.id}:63`);
  await send(dayMessage(64, 25, { photo: photo("list-update"), caption: "12. Готово", reply_to_message: sparse }));
  assert.equal((await tasks.get(first)).status, "TODO");
  assert.equal((await tasks.get(second)).status, "DONE");
  assert.equal((await tasks.listComments(second, { limit: 5 })).items[0].photoFileId, "list-update");
});
