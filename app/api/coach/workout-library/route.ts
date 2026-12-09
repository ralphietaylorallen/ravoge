import { NextResponse } from "next/server";
import { getActiveMembership, getVerifiedUser } from "@/lib/auth";

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (origin && (!URL.canParse(origin) || new URL(origin).host !== host)) {
    return NextResponse.json({ error: "Open Ravoge directly to upload workouts." }, { status: 403 });
  }
  const { supabase, userId } = await getVerifiedUser();
  if (!userId) return NextResponse.json({ error: "Sign in again to upload workouts." }, { status: 401 });
  const membership = await getActiveMembership(userId, supabase);
  if (membership?.role !== "coach") return NextResponse.json({ error: "Active Coach access is required." }, { status: 403 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body.id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.id) ||
    typeof body.filename !== "string" || !body.filename.trim() || body.filename.length > 240 ||
    !Number.isSafeInteger(body.offset) || body.offset < 0 || !Array.isArray(body.blocks) ||
    typeof body.finish !== "boolean") {
    return NextResponse.json({ error: "This workout upload could not be read." }, { status: 400 });
  }
  const { data, error } = await supabase.rpc("append_coach_workout_import", {
    gym_id: membership.organization_id,
    upload_id: body.id,
    upload_filename: body.filename,
    first_ordinal: body.offset,
    blocks: body.blocks,
    finish: body.finish,
  }).abortSignal(AbortSignal.timeout(12_000));
  if (error || typeof data !== "number") {
    const status = error?.code === "42501" ? 403 : error?.code === "22023" ? 400 : 503;
    return NextResponse.json({ error: status === 400 ? "The file was empty or contained an invalid workout block." :
      status === 403 ? "Your Coach access changed. Sign in again." : "The workout upload was interrupted. Try again." }, { status });
  }
  return NextResponse.json({ count: data }, { headers: { "Cache-Control": "no-store" } });
}
