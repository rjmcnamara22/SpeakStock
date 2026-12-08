import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { squareClient } from "@/lib/square/client";
import { requireAdmin } from "@/lib/auth/requireAdmin";
import {
  buildInventoryReportExcel,
  buildInventoryReportFilename,
} from "@/lib/inventory/reportExcel";
import { buildInventoryReportData } from "@/lib/inventory/reportData";
import { sql } from "@/lib/db/client";
import { sendInventoryReportEmail } from "@/lib/inventory/reportEmail";
import {
  isCountEntry,
  MAX_ENTRIES_PER_SUBMISSION,
} from "@/lib/inventory/entryValidation";
import type { CountEntry } from "@/types/inventory";

type InventorySubmissionItem = {
  productId: string;
  productName: string;
  squareCount: number;
  physicalCount: number;
  difference: number;
};

type InventorySubmitRequest = {
  items: InventorySubmissionItem[];
  // Typed as unknown because it comes straight from the request body;
  // it's validated with isCountEntry before use.
  entries: unknown;
};

function isInventorySubmissionItem(
  value: unknown,
): value is InventorySubmissionItem {
  if (!value || typeof value !== "object") {
    return false;
  }

  const item = value as {
    productId?: unknown;
    productName?: unknown;
    squareCount?: unknown;
    physicalCount?: unknown;
    difference?: unknown;
  };

  return (
    typeof item.productId === "string" &&
    typeof item.productName === "string" &&
    typeof item.squareCount === "number" &&
    typeof item.physicalCount === "number" &&
    typeof item.difference === "number" &&
    Number.isInteger(item.squareCount) &&
    Number.isInteger(item.physicalCount) &&
    Number.isInteger(item.difference) &&
    item.squareCount >= 0 &&
    item.physicalCount >= 0
  );
}

function getAdjustmentReason(
  difference: number,
): "Lost" | "Inventory Received" {
  return difference < 0 ? "Lost" : "Inventory Received";
}

function buildInventoryAdjustmentChange(
  item: InventorySubmissionItem,
  locationId: string,
  occurredAt: string,
) {
  const adjustmentQuantity = Math.abs(item.difference);

  if (item.difference > 0) {
    return {
      type: "ADJUSTMENT" as const,
      adjustment: {
        referenceId: `speakstock-${randomUUID()}`,
        catalogObjectId: item.productId,
        locationId,
        fromState: "NONE" as const,
        toState: "IN_STOCK" as const,
        quantity: adjustmentQuantity.toString(),
        occurredAt,
      },
    };
  }

  return {
    type: "ADJUSTMENT" as const,
    adjustment: {
      referenceId: `speakstock-${randomUUID()}`,
      catalogObjectId: item.productId,
      locationId,
      fromState: "IN_STOCK" as const,
      toState: "WASTE" as const,
      quantity: adjustmentQuantity.toString(),
      occurredAt,
    },
  };
}

export async function POST(request: Request) {
  if (!(await requireAdmin())) {
    return NextResponse.json(
      { error: "Admin login required." },
      { status: 401 },
    );
  }

  try {
    const locationId = process.env.SQUARE_LOCATION_ID;

    if (!locationId) {
      return NextResponse.json(
        { error: "Missing SQUARE_LOCATION_ID environment variable." },
        { status: 500 },
      );
    }

    const body = (await request.json()) as InventorySubmitRequest;

    if (!Array.isArray(body.items)) {
      return NextResponse.json(
        { error: "Request body must include an items array." },
        { status: 400 },
      );
    }

    if (!Array.isArray(body.entries)) {
      return NextResponse.json(
        { error: "Request body must include an entries array." },
        { status: 400 },
      );
    }

    if (body.entries.length > MAX_ENTRIES_PER_SUBMISSION) {
      return NextResponse.json(
        { error: "Too many entries in one submission." },
        { status: 400 },
      );
    }

    // Reject the whole request if any entry is malformed. Silently dropping
    // entries would produce a report that doesn't match what was counted.
    if (!body.entries.every(isCountEntry)) {
      return NextResponse.json(
        { error: "One or more count entries are invalid." },
        { status: 400 },
      );
    }

    const entries: CountEntry[] = body.entries;

    const validItems = body.items.filter(isInventorySubmissionItem);

    const adjustmentItems = validItems.filter((item) => item.difference !== 0);

    if (adjustmentItems.length === 0) {
      return NextResponse.json(
        { error: "No inventory differences were submitted." },
        { status: 400 },
      );
    }

    const occurredAt = new Date().toISOString();

    const changes = adjustmentItems.map((item) =>
      buildInventoryAdjustmentChange(item, locationId, occurredAt),
    );

    const response = await squareClient.inventory.batchCreateChanges({
      idempotencyKey: randomUUID(),
      changes,
      ignoreUnchangedCounts: true,
    });

    const submissionId = randomUUID();

    // Save the submission, its line items, and exactly the count entries from
    // this session in a single Postgres transaction: either every row is
    // written or none are. Entries are only written here, at submit time, so
    // nothing reaches the database until an admin submits.
    await sql.transaction((txn) => [
      txn`
        INSERT INTO inventory_submissions (id, submitted_at, submitted_count)
        VALUES (${submissionId}, ${occurredAt}, ${adjustmentItems.length});
      `,
      ...validItems.map(
        (item) => txn`
          INSERT INTO inventory_submission_items (
            id,
            submission_id,
            product_id,
            product_name,
            square_count,
            physical_count,
            difference,
            label,
            adjustment_quantity,
            created_at
          )
          VALUES (
            ${randomUUID()},
            ${submissionId},
            ${item.productId},
            ${item.productName},
            ${item.squareCount},
            ${item.physicalCount},
            ${item.difference},
            ${getAdjustmentReason(item.difference)},
            ${Math.abs(item.difference)},
            ${occurredAt}
          );
        `,
      ),
      ...entries.map(
        (entry) => txn`
          INSERT INTO inventory_entries (
            id,
            product_id,
            product_name,
            quantity,
            raw_text,
            source,
            created_at,
            submitted_at,
            submission_id
          )
          VALUES (
            ${entry.id},
            ${entry.productId},
            ${entry.productName},
            ${entry.quantity},
            ${entry.rawText},
            ${entry.source},
            ${entry.createdAt},
            ${occurredAt},
            ${submissionId}
          )
          -- Entries saved by the old add-count flow already exist: link them
          -- to this submission instead of skipping them.
          ON CONFLICT (id) DO UPDATE
          SET submitted_at = EXCLUDED.submitted_at,
              submission_id = EXCLUDED.submission_id
          WHERE inventory_entries.submitted_at IS NULL;
        `,
      ),
    ]);

    const reportData = await buildInventoryReportData({
      submissionId,
      submittedAt: occurredAt,
    });

    const reportBuffer = await buildInventoryReportExcel({
      summaryRows: reportData.summaryRows,
      entryRows: reportData.entryRows,
    });

    const reportFilename = buildInventoryReportFilename(new Date(occurredAt));

    try {
      await sendInventoryReportEmail({
        reportBuffer,
        reportFilename,
        reportDate: new Date(occurredAt),
      });
    } catch (error) {
      console.error("Inventory report email failed:", error);
    }

    return NextResponse.json({
      success: true,
      submittedCount: adjustmentItems.length,
      submittedItems: adjustmentItems.map((item) => ({
        productId: item.productId,
        productName: item.productName,
        squareCount: item.squareCount,
        physicalCount: item.physicalCount,
        difference: item.difference,
        reason: getAdjustmentReason(item.difference),
        adjustmentQuantity: Math.abs(item.difference),
      })),
      result: response,
    });
  } catch (error) {
    console.error("Square inventory submit error:", error);

    const errorMessage =
      error instanceof Error ? error.message : "Unknown Square submit error.";

    return NextResponse.json(
      {
        error: "Failed to submit inventory adjustments to Square.",
        details:
          process.env.NODE_ENV === "development" ? errorMessage : undefined,
      },
      { status: 500 },
    );
  }
}
