import { NextResponse } from "next/server";
import { sql } from "@/lib/db/client";
import { requireAdmin } from "@/lib/auth/requireAdmin";

type InventoryEntryRow = {
  id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  raw_text: string;
  source: string;
  created_at: string;
  submitted_at: string | null;
  submission_id: string | null;
};

// Count entries are no longer saved one at a time. They are written to the
// database together with their submission in
// app/api/square/inventory/submit/route.ts, so there is no POST handler here.

export async function GET() {
  try {
    const rows = (await sql`
      SELECT
        id,
        product_id,
        product_name,
        quantity,
        raw_text,
        source,
        created_at,
        submitted_at,
        submission_id
      FROM inventory_entries
      ORDER BY created_at DESC
      LIMIT 100;
    `) as InventoryEntryRow[];

    return NextResponse.json({
      success: true,
      entries: rows.map((row) => ({
        id: row.id,
        productId: row.product_id,
        productName: row.product_name,
        quantity: row.quantity,
        rawText: row.raw_text,
        source: row.source,
        createdAt: row.created_at,
        submittedAt: row.submitted_at,
        submissionId: row.submission_id,
      })),
    });
  } catch (error) {
    console.error("Load inventory entries error:", error);

    return NextResponse.json(
      {
        error: "Failed to load inventory entries.",
        details:
          process.env.NODE_ENV === "development" && error instanceof Error
            ? error.message
            : undefined,
      },
      { status: 500 },
    );
  }
}

export async function DELETE(request: Request) {
  if (!(await requireAdmin())) {
    return NextResponse.json(
      { error: "Admin login required to delete inventory entries." },
      { status: 401 },
    );
  }

  try {
    const body = (await request.json()) as {
      id?: unknown;
    };

    if (typeof body.id !== "string" || body.id.trim().length === 0) {
      return NextResponse.json(
        { error: "A valid inventory entry ID is required." },
        { status: 400 },
      );
    }

    const deletedRows = await sql`
      DELETE FROM inventory_entries
      WHERE id = ${body.id}
        AND submitted_at IS NULL
        AND submission_id IS NULL
      RETURNING id;
    `;

    if (deletedRows.length === 0) {
      return NextResponse.json(
        {
          error:
            "Entry not found or already submitted. Submitted entries cannot be deleted.",
        },
        { status: 404 },
      );
    }

    return NextResponse.json({
      success: true,
      deletedId: body.id,
    });
  } catch (error) {
    console.error("Delete inventory entry error:", error);

    return NextResponse.json(
      {
        error: "Failed to delete inventory entry.",
        details:
          process.env.NODE_ENV === "development" && error instanceof Error
            ? error.message
            : undefined,
      },
      { status: 500 },
    );
  }
}
