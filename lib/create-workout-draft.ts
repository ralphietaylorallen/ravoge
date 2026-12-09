import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { coachWorkoutHistory } from "@/lib/coach-workout-history";
import { generationSaveIssue } from "@/lib/workout-generation-quality";
import { type GenerationInput } from "@/lib/workout-generation";
import { generateIntelligentWorkout, requiresReviewedGymRetry } from "@/lib/workout-intelligence";

import { ageFromBirthYear } from "@/lib/session-programming";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type GeneratedWorkoutDraftResult =
  | { ok: true; prescriptionId: string; generationIssue: string; workoutId?: string }
  | { ok: false; status: number; message: string; canUseSavedWorkout?: boolean };

export async function createGeneratedWorkoutDraft({
  clientId,
  bookingId,
  dayOfSession = false,
  organizationId,
  plannedFor,
  requireGymProgramming = false,
  supabase,
  userId,
}: {
  clientId: string;
  bookingId?: string;
  dayOfSession?: boolean;
  organizationId: string;
  plannedFor?: { date: string; time: string };
  requireGymProgramming?: boolean;
  supabase: SupabaseClient;
  userId: string;
}): Promise<GeneratedWorkoutDraftResult> {
  if (!UUID_PATTERN.test(clientId)) {
    return { ok: false, status: 404, message: "This Client is unavailable. Return to My Clients and choose an assigned Client." };
  }

  const initial = plannedFor
    ? await supabase.rpc("begin_planned_workout_draft", { target_organization_id: organizationId, target_client_user_id: clientId, target_date: plannedFor.date, target_time: plannedFor.time }).abortSignal(AbortSignal.timeout(5000))
    : bookingId
    ? await supabase.rpc("begin_booking_workout_draft", {target_booking_id:bookingId,target_client_user_id:clientId}).abortSignal(AbortSignal.timeout(5000))
    : await supabase.rpc("generate_initial_prescription_v0", {target_client_user_id:clientId}).abortSignal(AbortSignal.timeout(5000));
  const scheduled = !!bookingId || !!plannedFor;
  if (scheduled && !initial.error && initial.data?.workoutId) return {ok:true,prescriptionId:initial.data.prescriptionId ?? "",workoutId:initial.data.workoutId,generationIssue:""};
  const data = scheduled ? initial.data?.prescriptionId : initial.data;
  const error = initial.error;
  if (scheduled && initial.data?.busy) return {ok:false,status:409,message:"This workout is still being prepared. Reopen the plan in a moment."};
  if (scheduled && !error && initial.data?.reused && typeof data === "string") return {ok:true,prescriptionId:data,generationIssue:"",workoutId:initial.data.workoutId ?? undefined};
  if (error || typeof data !== "string") {
    return { ok: false, status: 409,
      canUseSavedWorkout: error?.code !== "42501" && (error?.code === "P0002" || isUnavailableProgramming(error?.message)),
      message: "The personalized draft could not be created for this selection.",
    };
  }

  const { data: input, error: inputError } = await supabase.rpc("get_pound_generation_input", {
    target_prescription_id: data,
  }).abortSignal(AbortSignal.timeout(5000));
  if (inputError || !input) {
    await supabase.rpc("discard_incomplete_quality_draft", { target_prescription_id: data }).abortSignal(AbortSignal.timeout(5000));
    const needsPainReview = inputError?.message.includes("Review the new pain check-in");
    return {
      ok: false,
      status: 409,
      canUseSavedWorkout: !needsPainReview,
      message: needsPainReview
        ? "Today’s pain check-in needs a Coach decision. Review the readiness recommendation before creating a workout. No workout was assigned."
        : "Training inputs changed or could not be checked. Review the latest intake and try Create workout again. No workout was assigned.",
    };
  }

  const clientPrescriptions = <Columns extends string>(columns: Columns) => supabase.from("generated_prescriptions").select(columns)
    .eq("organization_id", organizationId).eq("client_user_id", clientId).eq("coach_user_id", userId).neq("id", data);
  const [intake, recent, approved, saved, sessionContext, manualPlans] = await Promise.all([
    supabase.from("client_intakes").select("birth_year").eq("id", input.intakeId).eq("organization_id", organizationId)
      .eq("client_user_id", clientId).abortSignal(AbortSignal.timeout(5000)).maybeSingle(),
    clientPrescriptions("original_recommendation").in("status", ["draft", "assigned"])
      .neq("engine_version", "prescription-v0.2").order("generated_at", { ascending: false }).limit(3).abortSignal(AbortSignal.timeout(5000)),
    clientPrescriptions("status, original_recommendation, final_prescription, changed_at:approved_at")
      .eq("status", "assigned").eq("coach_modified", true).order("approved_at", { ascending: false, nullsFirst: false })
      .limit(8).abortSignal(AbortSignal.timeout(5000)),
    clientPrescriptions("status, original_recommendation, coach_draft:generation_context->coachDraft, changed_at:generation_context->>draftSavedAt")
      .eq("status", "draft").not("generation_context->>draftSavedAt", "is", null)
      .order("generation_context->>draftSavedAt", { ascending: false }).limit(8).abortSignal(AbortSignal.timeout(5000)),
    supabase.rpc("get_recent_session_report_context", { target_prescription_id: data }).abortSignal(AbortSignal.timeout(5000)),
    supabase.from("workout_assignments")
      .select("workout_exercises(exercise_name, library_exercise_id, sets, reps, rest_seconds, sort_order, prescription_details)")
      .eq("organization_id", organizationId).eq("client_user_id", clientId).eq("coach_user_id", userId)
      .is("source_prescription_id", null).neq("status", "cancelled")
      .order("created_at", { ascending: false }).limit(5).abortSignal(AbortSignal.timeout(5000)),
  ]);
  if (intake.error || recent.error || approved.error || saved.error || sessionContext.error || manualPlans.error) {
    await supabase.rpc("discard_incomplete_quality_draft", { target_prescription_id: data }).abortSignal(AbortSignal.timeout(5000));
    return { ok: false, status: 503, canUseSavedWorkout: true, message: "The saved intake, coach edits or recent sessions could not be loaded. Try again." };
  }
  const edited = [
    ...(approved.data ?? []).map(row => ({ ...row, coach_draft: null })),
    ...(saved.data ?? []).map(row => ({ ...row, final_prescription: null })),
  ].sort((a, b) => (Date.parse(b.changed_at ?? "") || 0) - (Date.parse(a.changed_at ?? "") || 0)).slice(0, 8);
  const generationInput: GenerationInput = {
    ...input,
    requireGymProgramming,
    ...(scheduled && !dayOfSession ? { todayReadiness: null } : {}),
    recentSessionContext: sessionContext.data,
    age: ageFromBirthYear(intake.data?.birth_year),
    coachWorkoutHistory: coachWorkoutHistory(edited),
    manualCoachPlans: manualPlans.data ?? [],
    recentDrafts: (recent.data ?? []).filter(row => Array.isArray(row.original_recommendation))
      .map(row => ({ exercises: row.original_recommendation })),
  };

  // Bound paid calls per authenticated trainer.
  const { count, error: countError } = await supabase
    .from("generated_prescriptions")
    .select("id", { count: "exact", head: true })
    .eq("coach_user_id", userId)
    .gte("generated_at", new Date(Date.now() - 60_000).toISOString())
    .abortSignal(AbortSignal.timeout(5000));
  const result = countError || (count ?? 4) > 3
    ? { workout: null, reason: "unavailable" as const, intelligence: undefined }
    : await generateIntelligentWorkout(generationInput);
  if((requireGymProgramming || (input as GenerationInput).intakeContext?.version===2) && !result.workout) {
    await supabase.rpc("discard_incomplete_quality_draft", { target_prescription_id: data }).abortSignal(AbortSignal.timeout(5000));
    if (countError || count === null) return { ok: false, status: 503, canUseSavedWorkout: true, message: "Ravoge could not check the recent generation count. Try again shortly." };
    if (count > 3) return { ok: false, status: 429, canUseSavedWorkout: true, message: "Wait a minute before trying another workout draft." };
    const retryable = result.reason === "not_configured" || result.reason === "unavailable" || result.reason === "timeout";
    const providerStatus = "providerStatus" in result ? result.providerStatus : undefined;
    const message = "blocker" in result && result.blocker ? result.blocker :
      result.reason === "not_configured" ? "OpenAI is unconfigured for this Ravoge deployment. You can use the coach-built workout editor." :
      "quotaExhausted" in result && result.quotaExhausted ? "The OpenAI project has no generation quota available. You can use the coach-built workout editor." :
      providerStatus === 401 || providerStatus === 403 ? "OpenAI denied access for Ravoge. You can use the coach-built workout editor." :
      providerStatus === 404 ? "The configured OpenAI workout model is unavailable. You can use the coach-built workout editor." :
      providerStatus === 400 ? "OpenAI rejected the workout request. You can use the coach-built workout editor." :
      providerStatus === 429 ? "OpenAI is temporarily limiting workout requests. Try again shortly." :
      retryable ? "The workout generator did not finish. Try again shortly or use the coach-built workout editor. No workout was assigned." :
      "A verified workout could not be created from compatible gym programming. Review the intake and gym references, then try again. No workout was assigned.";
    return { ok: false, status: retryable ? 503 : 409, canUseSavedWorkout: true, message };
  }
  // The legacy deterministic fallback reads exact-goal references. If the
  // wider reviewed catalog has compatible sources but that older shortlist
  // is empty, do not silently call global programming a gym-informed fallback.
  // Leave manual creation available and ask for a fresh provider attempt.
  if (!result.workout && requiresReviewedGymRetry(input as GenerationInput)) {
    await supabase.rpc("discard_incomplete_quality_draft", { target_prescription_id: data }).abortSignal(AbortSignal.timeout(5000));
    return { ok: false, status: 503, canUseSavedWorkout: true, message: "Reviewed gym programming is available, but automated adaptation could not finish. Try Create workout again shortly, or use the manual builder. No generic replacement was assigned." };
  }
  let generationIssue = result.reason === "invalid_output"
    ? `output:${"issue" in result ? result.issue : result.reason}`
    : "";

  let { error: saveError } = await supabase.rpc("complete_pound_prescription", {
    target_prescription_id: data,
    expected_snapshot: input.snapshot,
    proposed_workout: result.workout,
    generation_details: {
      ...(result.workout ? { model: result.model } : { reason: result.reason }),
      ...("method" in result && result.method ? {method:result.method,providerIssue:result.providerIssue}:{}),
      ...(result.intelligence ? { intelligence: result.intelligence, sourceReviewIds: result.workout?.sourceReviewIds ?? [] } : {}),
      ...("evidence" in result && result.evidence ? {evidence:result.evidence,provenanceAudit:result.workout?.provenanceAudit,coachReview:result.workout?.coachReview}:{}),
    },
  }).abortSignal(AbortSignal.timeout(5000));

  if (saveError && result.workout) {
    console.warn("[Ravoge generation] database rejected draft", {
      issue: generationSaveIssue(saveError.message),
      code: /^[A-Z0-9]{5}$/.test(saveError.code ?? "") ? saveError.code : "transport",
    });
    generationIssue = `save:${/^[A-Z0-9]{5}$/.test(saveError.code ?? "") ? saveError.code : "transport"}:${generationSaveIssue(saveError.message)}`;
    const fallback = requireGymProgramming || requiresReviewedGymRetry(input as GenerationInput) || (input as GenerationInput).knowledgeCounts?.referenceEnabled
      ? {error:saveError} : await supabase.rpc("complete_pound_prescription", {
      target_prescription_id: data,
      expected_snapshot: input.snapshot,
      proposed_workout: null,
      generation_details: { reason: "invalid_output" },
    }).abortSignal(AbortSignal.timeout(5000));
    saveError = fallback.error;
  }

  if (saveError) {
    await supabase.rpc("discard_incomplete_quality_draft", { target_prescription_id: data }).abortSignal(AbortSignal.timeout(5000));
    return { ok: false, status: 409, canUseSavedWorkout: true, message: "The training snapshot changed or validation failed. Review intake, restrictions and equipment, then create a fresh draft. Nothing was assigned." };
  }

  if (bookingId) {
    const {error:finishError}=await supabase.rpc("finish_booking_workout_draft",{target_prescription_id:data});
    if(finishError)return {ok:false,status:409,message:"The draft was generated but could not be confirmed. Reopen the scheduled session before trying again."};
  }
  return { ok: true, prescriptionId: data, generationIssue };
}

function isUnavailableProgramming(message = "") {
  return message.startsWith("[") || /\b(?:intake|equipment|no compatible|not enough safe exercises)\b/i.test(message);
}
