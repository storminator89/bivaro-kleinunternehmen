CREATE TABLE "InvoiceEditorDraft" (
    "userId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "activeSlot" TEXT,
    "fields" JSONB,
    "revision" INTEGER NOT NULL CHECK ("revision" > 0),
    "lastMutationId" TEXT,
    "terminalState" TEXT,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("userId", "id"),
    CONSTRAINT "InvoiceEditorDraft_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "InvoiceEditorDraft_state_check" CHECK (
      ("activeSlot" IS NOT NULL AND "activeSlot" = "userId" AND "fields" IS NOT NULL AND "lastMutationId" IS NOT NULL AND "terminalState" IS NULL)
      OR ("activeSlot" IS NULL AND "fields" IS NULL AND "lastMutationId" IS NULL AND "terminalState" IS NOT NULL AND "terminalState" IN ('CONSUMED', 'DISCARDED'))
    )
);

CREATE UNIQUE INDEX "InvoiceEditorDraft_activeSlot_key" ON "InvoiceEditorDraft"("activeSlot");
