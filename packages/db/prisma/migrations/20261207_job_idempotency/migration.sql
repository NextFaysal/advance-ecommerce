-- CreateTable
CREATE TABLE "JobIdempotency" (
    "key" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JobIdempotency_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "JobDeadLetter" (
    "id" TEXT NOT NULL,
    "queue" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "errorCode" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL,
    "payloadRef" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JobDeadLetter_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "JobIdempotency_expiresAt_idx" ON "JobIdempotency"("expiresAt");

-- CreateIndex
CREATE INDEX "JobDeadLetter_queue_createdAt_idx" ON "JobDeadLetter"("queue", "createdAt");

