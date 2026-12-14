import { NextResponse } from "next/server";

import { getActiveMembership, getVerifiedUser } from "@/lib/auth";
import { selectTodayWorkout, workoutNowBuilderHref } from "@/lib/coach-workday";
import { createGeneratedWorkoutDraft } from "@/lib/create-workout-draft";
import { IntakeReviewRequired, prepareTrainingSession, prepareWithoutDailyCheckin, TrainingIntakeMissing } from "@/lib/training-session";
import { DEFAULT_ORGANIZATION_TIMEZONE, localDateInTimeZone } from "@/lib/timezone";

const UUID = /^[0-9a-f-]{36}$/i;

export const maxDuration=60;
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function reply(body: Record<string, string | boolean>, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request, { params }: { params: Promise<{ clientId: string }> }) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (origin && (!URL.canParse(origin) || new URL(origin).host !== host)) {
    return reply({ error: "Open Ravoge directly and try Create workout again." }, 403);
  }

  const { supabase, userId } = await getVerifiedUser();
  if (!userId) return reply({ error: "Your session ended. Sign in again, then create the workout." }, 401);
  const membership = await getActiveMembership(userId, supabase);
  if (!membership || membership.role !== "coach" && membership.role !== "owner") {
    return reply({ error: "Active Coach or Owner access is required." }, 403);
  }

  const { clientId } = await params;
  if (!UUID.test(clientId)) return reply({ error: "Client unavailable." }, 404);
  const body = await request.json().catch(() => null);
  const bookingId = body?.bookingId;
  const workoutId = body?.workoutId;
  if (body?.regenerate === true && membership.role === "coach" && !bookingId && !workoutId) {
    const result = await createGeneratedWorkoutDraft({ clientId, requireGymProgramming: true, organizationId: membership.organization_id, supabase, userId });
    if (!result.ok) return reply({ error: result.message, requiresIntakeReview: result.intakeReviewRequired === true, needsBirthYear: result.needsBirthYear === true }, result.status);
    return reply({ url: `/coach/clients/${clientId}/prescriptions/${result.prescriptionId}` }, 201);
  }
  const quickGeneration = body?.workoutNow === true && membership.role === "coach" && !bookingId && !workoutId;
  const requestId = body?.requestId;
  if (requestId != null && (!quickGeneration || typeof requestId !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId))) {
    return reply({ error: "Refresh Workout Now and try again." }, 400);
  }
  if (body?.skipReadiness === true && !quickGeneration) return reply({ error: "Open Workout Now to skip the daily check-in." }, 400);
  if ((bookingId !== undefined && (typeof bookingId !== "string" || !UUID.test(bookingId))) ||
      (workoutId !== undefined && (typeof workoutId !== "string" || !UUID.test(workoutId))) ||
      (bookingId && workoutId)) return reply({ error: "Choose a valid session or workout." }, 400);
  if ((bookingId || workoutId) && membership.role !== "coach") return reply({ error: "Coach access is required for this session." }, 403);
  const now = new Date();
  const gymId = membership.organization_id;
  async function openSavedWorkout() {
    const [gym, preview] = await Promise.all([
      supabase.from("organizations").select("timezone").eq("id", gymId).maybeSingle(),
      supabase.rpc("get_saved_workout_planner_preview", { target_gym_id: gymId, target_client_id: clientId }).abortSignal(AbortSignal.timeout(5000)),
    ]);
    if (preview.error?.code === "42501") return reply({ error: "Choose a client assigned to you." }, 403);
    const timezone = gym.data?.timezone ?? DEFAULT_ORGANIZATION_TIMEZONE;
    const manualUrl = workoutNowBuilderHref(clientId, now, timezone);
    if (preview.error) return reply({ error: "Saved workouts could not be loaded.", manualUrl }, 503);
    if (!preview.data) return reply({ error: "Fewer than seven compatible exercises are available from saved workouts and the approved exercise catalog.", manualUrl }, 409);
    const { data: rotation, error } = await supabase.rpc("advance_saved_workout_planner_rotation", {
      target_gym_id: gymId, target_client_id: clientId,
    }).abortSignal(AbortSignal.timeout(5000));
    if (error || typeof rotation !== "number" || !Number.isSafeInteger(rotation) || rotation < 1) {
      return reply({ error: "The next saved workout could not be loaded.", manualUrl }, 503);
    }
    return reply({ url: workoutNowBuilderHref(clientId, now, timezone, rotation) });
  }
  let sessionDate: string | undefined;
  if (bookingId) {
    const { data: booking, error } = await supabase.from("bookings")
      .select("starts_at,timezone,status,session_type").eq("id", bookingId)
      .eq("organization_id", membership.organization_id).eq("coach_user_id", userId)
      .eq("client_user_id", clientId).maybeSingle();
    if (error) return reply({ error: "This appointment could not be verified. Refresh and try again." }, 503);
    if (!booking || booking.status !== "scheduled" || booking.session_type === "Intake" ||
        localDateInTimeZone(booking.starts_at, booking.timezone) !== localDateInTimeZone(now, booking.timezone)) {
      return reply({ error: "Open today’s scheduled training session to check readiness." }, 409);
    }
    sessionDate = localDateInTimeZone(booking.starts_at, booking.timezone);
  }
  if (workoutId) {
    const { data: workout, error } = await supabase.from("workout_assignments").select("status").eq("id", workoutId)
      .eq("organization_id", membership.organization_id).eq("coach_user_id", userId).eq("client_user_id", clientId).maybeSingle();
    if (error) return reply({ error: "The planned workout could not be verified. Refresh and try again." }, 503);
    if (!workout || !["assigned", "in_progress"].includes(workout.status)) {
      return reply({ error: "This planned workout is unavailable. Reopen the client’s plan." }, 409);
    }
  }
  try {
    if (body?.skipReadiness === true) await prepareWithoutDailyCheckin(supabase, clientId, body);
    else await prepareTrainingSession(supabase, clientId, body, workoutId ?? null);
  } catch (error) {
    if (quickGeneration && body?.skipReadiness === true && error instanceof TrainingIntakeMissing) return openSavedWorkout();
    return reply({
      error: error instanceof Error ? error.message : "Today’s check-in could not be saved.",
      ...(error instanceof IntakeReviewRequired ? { requiresIntakeReview: true } : {}),
    }, 422);
  }
  if (workoutId) return reply({ url: `/coach/clients/${clientId}/workouts/${workoutId}` }, 200);
  if (bookingId) {
    const result = await createGeneratedWorkoutDraft({ clientId, bookingId, sessionDate, dayOfSession: true, requireGymProgramming: true, organizationId: membership.organization_id, supabase, userId });
    if (!result.ok) return reply({ error: result.message, requiresIntakeReview: result.intakeReviewRequired === true, needsBirthYear: result.needsBirthYear === true }, result.status);
    const base = `/coach/clients/${clientId}`;
    if (result.workoutId) return reply({ url: `${base}/workouts/${result.workoutId}` }, 200);
    const issue = result.generationIssue ? `?generationIssue=${encodeURIComponent(result.generationIssue)}` : "";
    return reply({ url: `${base}/prescriptions/${result.prescriptionId}${issue}` }, 201);
  }

  if (!quickGeneration) {
    const { data: organization } = await supabase
      .from("organizations")
      .select("timezone")
      .eq("id", membership.organization_id)
      .maybeSingle();
    const timezone = organization?.timezone ?? DEFAULT_ORGANIZATION_TIMEZONE;
    const today = localDateInTimeZone(now, timezone);
    const { data: existingWorkouts, error: existingError } = await supabase
      .from("workout_assignments")
      .select("id,status,scheduled_time")
      .eq("organization_id", membership.organization_id)
      .eq("coach_user_id", userId)
      .eq("client_user_id", clientId)
      .eq("scheduled_date", today)
      .in("status", ["assigned", "in_progress"])
      .order("scheduled_time", { ascending: true, nullsFirst: false })
      .limit(10);
    if(existingError)return reply({error:"Saved workouts could not be checked. Try again before creating another workout."},503);
    const existingWorkout = selectTodayWorkout(existingWorkouts ?? [], now, timezone);
    if (existingWorkout) return reply({ url: `/${membership.role}/clients/${clientId}/workouts/${existingWorkout.id}` }, 200);
  }
  const result = await createGeneratedWorkoutDraft({ clientId, requireGymProgramming: membership.role === "coach", requestId, organizationId: membership.organization_id, supabase, userId });
  if (!result.ok) return quickGeneration && result.canUseSavedWorkout ? openSavedWorkout() : reply({ error: result.message, requiresIntakeReview: result.intakeReviewRequired === true, needsBirthYear: result.needsBirthYear === true }, result.status);

  if (result.workoutId) return reply({ url: `/coach/clients/${clientId}/workouts/${result.workoutId}?mode=now` });
  const suffix = result.generationIssue
    ? `?generationIssue=${encodeURIComponent(result.generationIssue)}`
    : "";
  return reply({ url: `/${membership.role}/clients/${clientId}/prescriptions/${result.prescriptionId}${suffix}` }, 201);
}
