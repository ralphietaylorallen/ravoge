import { NextResponse } from "next/server";
import { getActiveMembership, getVerifiedUser } from "@/lib/auth";
import { createGeneratedWorkoutDraft } from "@/lib/create-workout-draft";
import { isGeneratedWorkoutDuration } from "@/lib/planned-workout-duration";
import { validLocalDate } from "@/lib/coach-availability";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

const reply = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request, { params }: { params: Promise<{ clientId: string }> }) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (origin && (!URL.canParse(origin) || new URL(origin).host !== host)) return reply({ error: "Open Ravoge directly to plan a workout." }, 403);
  const { supabase, userId } = await getVerifiedUser();
  if (!userId) return reply({ error: "Sign in again to plan a workout." }, 401);
  const membership = await getActiveMembership(userId, supabase);
  if (membership?.role !== "coach") return reply({ error: "Active Coach access is required." }, 403);
  const { clientId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(clientId)) return reply({ error: "Client unavailable." }, 404);
  const body = await request.json().catch(() => null);
  if (typeof body?.date !== "string" || !validLocalDate(body.date) || typeof body?.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.time)) {
    return reply({ error: "Choose a valid date and time." }, 400);
  }
  const durationMinutes = body.durationMinutes;
  if (durationMinutes !== undefined && !isGeneratedWorkoutDuration(durationMinutes)) {
    return reply({ error: "Choose a 45- or 60-minute session." }, 400);
  }
  const replaceDraftId = body.replaceDraftId;
  if (replaceDraftId !== undefined && (typeof replaceDraftId !== "string" || !/^[0-9a-f-]{36}$/i.test(replaceDraftId))) {
    return reply({ error: "Reopen the draft before generating another workout." }, 400);
  }
  const result = await createGeneratedWorkoutDraft({ clientId, organizationId: membership.organization_id,
    plannedFor: { date: body.date, time: body.time, ...(durationMinutes ? { durationMinutes } : {}) },
    ...(replaceDraftId ? { replaceDraftId } : {}), supabase });
  if (!result.ok) {
    return reply({ error: result.message, requiresIntakeReview: result.intakeReviewRequired === true,
      needsBirthYear: result.needsBirthYear === true }, result.status);
  }
  const base = `/coach/clients/${clientId}`;
  return reply({ url: result.workoutId ? `${base}/workouts/${result.workoutId}`
    : `${base}/prescriptions/${result.prescriptionId}?mode=plan` }, result.workoutId || result.reused ? 200 : 201);
}
