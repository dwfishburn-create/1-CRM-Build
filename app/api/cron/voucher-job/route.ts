import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { runVoucherJob } from "@/lib/vouchers";

// Daily CBRE voucher job (12/14/2026, voucher build Part 2) — see lib/vouchers.ts.
// vercel.json runs it at 11:20 UTC (~5:20 a.m. Central), after the deadline
// warnings and before the weekday morning sweep reads the Dashboard. Same
// CRON_SECRET guard as /api/cron/deadline-warnings. The Dashboard also runs it
// on load, so a missed run is caught the first time Dan opens the app.
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "CRON_SECRET is not set." }, { status: 500 });
  }
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json(await runVoucherJob());
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
