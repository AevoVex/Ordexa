ALTER TABLE "Task"
  ADD COLUMN "planScope" TEXT,
  ADD COLUMN "planDate" TEXT,
  ADD COLUMN "planItem" INTEGER,
  ADD COLUMN "planMessage" INTEGER,
  ADD COLUMN "planPostedDay" TEXT;
CREATE UNIQUE INDEX "Task_planScope_planDate_planItem_key" ON "Task"("planScope","planDate","planItem");
CREATE INDEX "Task_planScope_planMessage_idx" ON "Task"("planScope","planMessage");
CREATE TABLE "ShiftReport" (
  "id" SERIAL PRIMARY KEY, "scope" TEXT NOT NULL, "day" TEXT NOT NULL,
  "messageId" INTEGER NOT NULL, "author" TEXT NOT NULL, "telegramId" TEXT,
  "text" TEXT NOT NULL, "photoFileId" TEXT, "albumId" TEXT
);
CREATE UNIQUE INDEX "ShiftReport_scope_messageId_key" ON "ShiftReport"("scope","messageId");
CREATE INDEX "ShiftReport_scope_day_messageId_idx" ON "ShiftReport"("scope","day","messageId");
