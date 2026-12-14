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
  if (body.anotherSavedWorkout !== true) {
    const result = await createGeneratedWorkoutDraft({ clientId, requireGymProgramming: true, organizationId: membership.organization_id,
      plannedFor: { date: body.date, time: body.time, ...(durationMinutes ? { durationMinutes } : {}) },
      ...(replaceDraftId ? { replaceDraftId } : {}), supabase, userId });
    if (result.ok) {
      const base = `/coach/clients/${clientId}`;
      const query = new URLSearchParams({ mode: "plan" });
      if (result.generationIssue) query.set("generationIssue", result.generationIssue);
      return reply({ url: result.workoutId ? `${base}/workouts/${result.workoutId}` : `${base}/prescriptions/${result.prescriptionId}?${query}` }, result.workoutId || result.reused ? 200 : 201);
    }
    if (!result.canUseSavedWorkout || (!result.needsInitialIntake && (durationMinutes || replaceDraftId))) {
      return reply({ error: result.message, requiresIntakeReview: result.intakeReviewRequired === true, needsBirthYear: result.needsBirthYear === true }, result.status);
    }
  }
  const { data: rotation, error } = await supabase.rpc("advance_saved_workout_planner_rotation", {
    target_gym_id: membership.organization_id, target_client_id: clientId,
  }).abortSignal(AbortSignal.timeout(5000));
  if (error?.code === "42501") return reply({ error: "Choose a client assigned to you." }, 403);
  if (error || typeof rotation !== "number" || !Number.isSafeInteger(rotation) || rotation < 1) {
    return reply({ error: "Ravoge couldn’t load the next saved workout. Try again." }, 503);
  }
  const query = new URLSearchParams({ client: clientId, date: body.date, time: body.time, edit: "saved", rotation: String(rotation) });
  if (durationMinutes) query.set("duration", String(durationMinutes));
  if (body.workoutNow === true) query.set("from", "now");
  return reply({ url: `/coach/plan-workouts?${query}#workout-editor` });
}
