CREATE TABLE "ForumReportMessage" (
    "id" SERIAL NOT NULL,
    "chatId" TEXT NOT NULL,
    "topicId" INTEGER NOT NULL,
    "messageId" INTEGER NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL,
    "data" JSONB NOT NULL,
    "analysis" JSONB,
    "analyzeAfter" TIMESTAMP(3),
    CONSTRAINT "ForumReportMessage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ForumReportMessage_chatId_messageId_key" ON "ForumReportMessage"("chatId", "messageId");
CREATE INDEX "ForumReportMessage_chatId_sentAt_id_idx" ON "ForumReportMessage"("chatId", "sentAt", "id");
CREATE INDEX "ForumReportMessage_chatId_analyzeAfter_id_idx" ON "ForumReportMessage"("chatId", "analyzeAfter", "id");
