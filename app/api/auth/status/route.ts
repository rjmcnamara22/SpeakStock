import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth/requireAdmin";

export async function GET() {
  return NextResponse.json({ isAdmin: await requireAdmin() });
}
