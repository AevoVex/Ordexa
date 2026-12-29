const assert = require("node:assert/strict");
const test = require("node:test");
const { parseForumHistory } = require("../dist/reporting/forum-history");
const { forumMessageData, forumMessageForStorage } = require("../dist/reporting/forum-context");

const forum = messages => ({ id: 123456789, type: "private_supergroup", messages });
const message = (id, fields) => ({ id, type: "message", date_unixtime: "1797002140", ...fields });

test("imports old and current IDs, resolves topic chains, and keeps media metadata", () => {
  const { rows, summary } = parseForumHistory(forum([
    message(31, { from: "Анна", from_id: "user985", reply_to_message_id: 30,
      text: [" ", { type: "bold", text: "Готово" }, " ✅"] }),
    message(30, { reply_to_message_id: 26, photo: "photos/photo_1.jpg" }),
    { id: 26, type: "service", action: "topic_created" },
    message(-999829680, { from: "Канал", from_id: "channel987654321", text: "История" }),
    message(40, { message_thread_id: 28, text: "", rich_message: { blocks: [
      { type: "paragraph", text: { type: "plain", text: "Первая строка" } },
      { type: "paragraph", text: { type: "plain", text: "Вторая строка" } },
    ] } }),
    message(41, { topic_id: 29, file: "video.mp4", file_name: "video.mp4", mime_type: "video/mp4" }),
    message(42, { text: "" }),
  ]));

  assert.deepEqual(summary, {
    chatId: "-1000123456789", exportEntries: 7, ready: 5, serviceMessages: 1,
    emptyMessages: 1, fallbackToGeneral: 1, withMedia: 2,
  });
  assert.deepEqual(rows.map(row => [row.messageId, row.topicId]), [
    [31, 26], [30, 26], [-999829680, 1], [40, 28], [41, 29],
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(forumMessageData.parse(rows[0].data))), {
    text: "Готово ✅", telegramId: "985", author: "Анна", replyTo: 30,
  });
  assert.equal(rows[0].sentAt.getTime(), 1797002140000);
  assert.equal(rows[1].data.exportedMedia.photo, "photos/photo_1.jpg");
  assert.equal(rows[1].data.photoFileId, undefined);
  assert.equal(rows[2].data.senderChatId, "-1000987654321");
  assert.equal(rows[3].data.text, "Первая строка\nВторая строка");
  assert.equal(rows[4].data.exportedMedia.mimeType, "video/mp4");
  const now = new Date();
  assert.equal(forumMessageForStorage(rows[0], now).analyzeAfter, now);
  assert.equal(forumMessageForStorage(rows[1], now).analyzeAfter, null);
});

test("uses General when reply targets are missing or form a cycle", () => {
  const { rows, summary } = parseForumHistory(forum([
    message(10, { reply_to_message_id: 11, text: "One" }),
    message(11, { reply_to_message_id: 10, text: "Two" }),
    message(12, { reply_to_message_id: 99, text: "Three" }),
  ]));
  assert.equal(summary.fallbackToGeneral, 3);
  assert.deepEqual(rows.map(row => [row.topicId, row.data.replyTo]), [[1, 11], [1, 10], [1, 99]]);
});

test("rejects invalid dates, duplicate IDs, and exports from outside supergroups", () => {
  assert.throws(() => parseForumHistory(forum([message(1, { date_unixtime: "soon" })])), /messages\.0\.date_unixtime/);
  assert.throws(() => parseForumHistory(forum([message(1), message(1)])), /duplicate message IDs/);
  assert.throws(() => parseForumHistory({ ...forum([]), type: "personal_chat" }), /forum export at type/);
});
