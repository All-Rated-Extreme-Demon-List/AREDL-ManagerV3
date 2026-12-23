-- CreateTable
CREATE TABLE "ucShifts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "user" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Running',
    "startAt" DATETIME NOT NULL,
    "endAt" DATETIME NOT NULL,
    "pointsChange" INTEGER,
    "remindedDays" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ucShiftRecords" (
    "shiftId" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "levelName" TEXT NOT NULL,
    "levelPosition" INTEGER,
    "submitter" TEXT NOT NULL,
    "completed" BOOLEAN NOT NULL DEFAULT false,

    PRIMARY KEY ("shiftId", "submissionId"),
    CONSTRAINT "ucShiftRecords_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "ucShifts" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ucShiftCycles" (
    "startAt" DATETIME NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "ucShifts_status_endAt_idx" ON "ucShifts"("status", "endAt");

-- CreateIndex
CREATE INDEX "ucShiftRecords_submissionId_idx" ON "ucShiftRecords"("submissionId");
