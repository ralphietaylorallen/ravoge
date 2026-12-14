import "server-only";
import { rowerTarget } from "./rower-target";
import { trainingDayContext } from "./training-day-context";

import type { WorkoutReadiness } from "@/lib/workout-readiness";
import type { SupabaseClient } from "@supabase/supabase-js";

import { coachWorkoutHistory } from "@/lib/coach-workout-history";
import { generationSaveIssue } from "@/lib/workout-generation-quality";
import { type GenerationInput } from "@/lib/workout-generation";
import { generateIntelligentWorkout } from "@/lib/workout-intelligence";

import { buildClientTrainingProgram, isTrainingProgramGoal, PROGRAM_EXERCISE_COUNT, programSession, programSessionDecision, readClientTrainingProgram } from "@/lib/client-training-program";
import { DEFAULT_ORGANIZATION_TIMEZONE, localDateInTimeZone, shiftLocalDate } from "@/lib/timezone";
import { ageFromBirthYear } from "@/lib/session-programming";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type GeneratedWorkoutDraftResult =
  | { ok: true; prescriptionId: string; generationIssue: string; workoutId?: string; reused?: boolean }
  | { ok: false; status: number; message: string; canUseSavedWorkout?: boolean; intakeReviewRequired?: boolean; needsInitialIntake?: boolean };

export async function createGeneratedWorkoutDraft({
  clientId,
  bookingId,
  dayOfSession = false,
  organizationId,
  plannedFor,
  replaceDraftId,
  requireGymProgramming = false,
  sessionDate,
  supabase,
  userId,
}: {
  clientId: string;
  bookingId?: string;
  dayOfSession?: boolean;
  organizationId: string;
  plannedFor?: { date: string; time: string; durationMinutes?: 45 | 60 };
  replaceDraftId?: string;
  requireGymProgramming?: boolean;
  sessionDate?: string;
  supabase: SupabaseClient;
  userId: string;
}): Promise<GeneratedWorkoutDraftResult> {
  if (!UUID_PATTERN.test(clientId)) {
    return { ok: false, status: 404, message: "This Client is unavailable. Return to My Clients and choose an assigned Client." };
  }

  const initial = plannedFor
    ? await supabase.rpc("begin_planned_workout_draft", {
      target_organization_id: organizationId, target_client_user_id: clientId, target_date: plannedFor.date, target_time: plannedFor.time,
      ...(plannedFor.durationMinutes ? { target_duration_minutes: plannedFor.durationMinutes } : {}),
    }).abortSignal(AbortSignal.timeout(5000))
    : bookingId
    ? await supabase.rpc("begin_booking_workout_draft", {target_booking_id:bookingId,target_client_user_id:clientId}).abortSignal(AbortSignal.timeout(5000))
    : await supabase.rpc("generate_initial_prescription_v0", {target_client_user_id:clientId}).abortSignal(AbortSignal.timeout(5000));
  const scheduled = !!bookingId || !!plannedFor;
  if (scheduled && !initial.error && initial.data?.workoutId) return {ok:true,prescriptionId:initial.data.prescriptionId ?? "",workoutId:initial.data.workoutId,generationIssue:""};
  let data = scheduled ? initial.data?.prescriptionId : initial.data;
  let error = initial.error;
  let replacement = false;
  if (scheduled && initial.data?.busy) return {ok:false,status:409,message:"This workout is still being prepared. Reopen the plan in a moment."};
  if (scheduled && !error && initial.data?.reused && typeof data === "string") {
    if (data !== replaceDraftId) return { ok: true, prescriptionId: data, generationIssue: "", reused: true };
    const pending = await supabase.rpc("begin_workout_draft_replacement", { target_prescription_id: data }).abortSignal(AbortSignal.timeout(5000));
    if (pending.data?.busy) return { ok: false, status: 409, message: "A new draft is already being prepared. Try again in a moment." };
    data = pending.data?.prescriptionId;
    error = pending.error;
    replacement = true;
  }
  if (error || typeof data !== "string") {
    if (error?.message.startsWith("[")) {
      const { data: readiness } = await supabase.rpc("get_workout_generation_readiness", { target_client_user_id: clientId })
        .abortSignal(AbortSignal.timeout(5000));
      const status = readiness as WorkoutReadiness | null;
      if (status?.needsSafetyReview === true) {
        return { ok: false, status: 409, intakeReviewRequired: true,
          message: "Confirm this client’s training restrictions in Intake, then generate the workout." };
      }
      if (status?.ready === false && status.reasons?.includes("Complete and save the Client intake and goals first.")) {
        return { ok: false, status: 409, canUseSavedWorkout: true, needsInitialIntake: true,
          message: "Save this client’s intake to generate a personalized workout." };
      }
    }
    return { ok: false, status: error?.code === "42501" ? 403 : 409,
      canUseSavedWorkout: error?.code !== "42501" && (error?.code === "P0002" || isUnavailableProgramming(error?.message)),
      message: error?.code === "42501" ? "Choose a client assigned to you."
        : isUnavailableProgramming(error?.message) ? "Ravoge couldn't find enough compatible exercises. Review this client’s restrictions and the available gym equipment."
        : "Ravoge couldn't start this draft. Reload the client’s plan and try again.",
    };
  }

  const { data: input, error: inputError } = await supabase.rpc("get_pound_generation_input", {
    target_prescription_id: data,
  }).abortSignal(AbortSignal.timeout(5000));
  if (inputError || !input) {
    await supabase.rpc("discard_incomplete_quality_draft", { target_prescription_id: data }).abortSignal(AbortSignal.timeout(5000));
    const needsPainReview = inputError?.message.includes("Review the new pain check-in");
    const needsIntakeReview = inputError?.message.includes("Review updated injury history");
    if (needsIntakeReview) return { ok: false, status: 409, intakeReviewRequired: true,
      message: "The client’s injury history changed. Confirm their training restrictions in Intake." };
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
  const [intake, recent, approved, saved, sessionContext, manualPlans, gym] = await Promise.all([
    supabase.from("client_intakes").select("birth_year,custom_fields,created_at,preferred_training_days,recovery_perception,soreness_fatigue,sleep_quality,stress_level").eq("id", input.intakeId).eq("organization_id", organizationId)
      .eq("client_user_id", clientId).abortSignal(AbortSignal.timeout(5000)).maybeSingle(),
    clientPrescriptions("original_recommendation").in("status", ["draft", "assigned", "discarded"])
      .neq("engine_version", "prescription-v0.2").order("generated_at", { ascending: false }).limit(48).abortSignal(AbortSignal.timeout(5000)),
    clientPrescriptions("status, original_recommendation, final_prescription, changed_at:approved_at")
      .eq("status", "assigned").eq("coach_modified", true).order("approved_at", { ascending: false, nullsFirst: false })
      .limit(8).abortSignal(AbortSignal.timeout(5000)),
    clientPrescriptions("status, original_recommendation, coach_draft:generation_context->coachDraft, changed_at:generation_context->>draftSavedAt")
      .in("status", ["draft", "discarded"]).not("generation_context->>draftSavedAt", "is", null)
      .order("generation_context->>draftSavedAt", { ascending: false }).limit(8).abortSignal(AbortSignal.timeout(5000)),
    supabase.rpc("get_recent_session_report_context", { target_prescription_id: data }).abortSignal(AbortSignal.timeout(5000)),
    supabase.from("workout_assignments")
      .select("workout_exercises(exercise_name, library_exercise_id, sets, reps, rest_seconds, sort_order, prescription_details)")
      .eq("organization_id", organizationId).eq("client_user_id", clientId).eq("coach_user_id", userId)
      .is("source_prescription_id", null).neq("status", "cancelled")
      .order("created_at", { ascending: false }).limit(5).abortSignal(AbortSignal.timeout(5000)),
    supabase.from("organizations").select("timezone").eq("id", organizationId)
      .abortSignal(AbortSignal.timeout(5000)).maybeSingle(),
  ]);
  if (intake.error || recent.error || approved.error || saved.error || sessionContext.error || manualPlans.error || gym.error) {
    await supabase.rpc("discard_incomplete_quality_draft", { target_prescription_id: data }).abortSignal(AbortSignal.timeout(5000));
    return { ok: false, status: 503, canUseSavedWorkout: true, message: "The saved intake, coach edits or recent sessions could not be loaded. Try again." };
  }
  const edited = [
    ...(approved.data ?? []).map(row => ({ ...row, coach_draft: null })),
    ...(saved.data ?? []).map(row => ({ ...row, status: "draft", final_prescription: null })),
  ].sort((a, b) => (Date.parse(b.changed_at ?? "") || 0) - (Date.parse(a.changed_at ?? "") || 0)).slice(0, 8);
  const timezone = gym.data?.timezone ?? DEFAULT_ORGANIZATION_TIMEZONE;
  const today = localDateInTimeZone(new Date(), timezone);
  // Existing screened intakes predate the saved-plan UI. Use the same builder,
  // with the saved intake date so repeatedly generating does not reset week one.
  const program = readClientTrainingProgram(intake.data?.custom_fields) ?? (intake.data && isTrainingProgramGoal(input.goal)
    ? buildClientTrainingProgram({
      startsOn: localDateInTimeZone(intake.data.created_at, timezone), goal: input.goal,
      sessionsPerWeek: input.frequency, sessionMinutes: input.duration,
      preferredDays: intake.data.preferred_training_days ?? [], experience: input.experience,
      recentWorkoutDays: input.intakeContext?.recentWorkoutDays ?? 0,
      recovery: intake.data.recovery_perception ?? 3, soreness: intake.data.soreness_fatigue ?? 3,
      sleepQuality: intake.data.sleep_quality ?? 3, stress: intake.data.stress_level ?? 3,
    }) : null);
  const draftDate = plannedFor?.date ?? sessionDate ?? today;
  const lastLogDate = draftDate < today ? draftDate : today;
  const firstLogDate = shiftLocalDate(lastLogDate, -6)!;
  const [completed, dailySleep, dailyNutrition, dailyActivity, dailyRecovery, rowingBaseline] = await Promise.all([
    program && supabase.from("workout_assignments").select("scheduled_date")
      .eq("organization_id", organizationId).eq("client_user_id", clientId).eq("status", "completed")
      .gte("scheduled_date", program.startsOn).lt("scheduled_date", draftDate)
      .order("scheduled_date", { ascending: false }).limit(21).abortSignal(AbortSignal.timeout(5000)),
    supabase.from("client_sleep_scores").select("log_date,score").eq("organization_id", organizationId)
      .eq("client_user_id", clientId).gte("log_date", firstLogDate).lte("log_date", lastLogDate).order("log_date").abortSignal(AbortSignal.timeout(5000)),
    supabase.from("client_daily_totals").select("log_date,calories,protein_grams").eq("organization_id", organizationId)
      .eq("client_user_id", clientId).gte("log_date", firstLogDate).lte("log_date", lastLogDate).order("log_date").abortSignal(AbortSignal.timeout(5000)),
    supabase.from("client_activity_entries").select("log_date,activity_type,duration_minutes,effort").eq("organization_id", organizationId)
      .eq("client_user_id", clientId).gte("log_date", firstLogDate).lte("log_date", lastLogDate).order("log_date", { ascending: false }).limit(40).abortSignal(AbortSignal.timeout(5000)),
    supabase.from("client_recovery_entries").select("log_date,recovery_type,duration_minutes").eq("organization_id", organizationId)
      .eq("client_user_id", clientId).gte("log_date", firstLogDate).lte("log_date", lastLogDate).is("deleted_at", null)
      .order("log_date", { ascending: false }).limit(20).abortSignal(AbortSignal.timeout(5000)),
    supabase.from("client_intake_baselines").select("rower_pace_seconds_per_500m,rower_time_seconds,rower_distance_m")
      .eq("intake_id", input.intakeId).abortSignal(AbortSignal.timeout(5000)).maybeSingle(),
  ]);
  const dailyContext = trainingDayContext(lastLogDate, draftDate, dailySleep.data ?? [],
    dailyNutrition.data ?? [], dailyActivity.data ?? [], dailyRecovery.data ?? []);
  if (completed && completed.error) {
    await supabase.rpc("discard_incomplete_quality_draft", { target_prescription_id: data }).abortSignal(AbortSignal.timeout(5000));
    return { ok: false, status: 503, message: "Ravoge could not verify completed sessions for this program. Try again." };
  }
  const sessionProgram = program && input.scheduledDurationMinutes ? { ...program, sessionMinutes: input.scheduledDurationMinutes } : program;
  const trainingSession = sessionProgram && programSession(sessionProgram, draftDate, completed ? completed.data.map(row => row.scheduled_date) : [], draftDate > today);
  const readiness = scheduled && !dayOfSession ? null : input.todayReadiness;
  const decision = trainingSession && programSessionDecision(trainingSession, {
    readiness,
    recentReports: sessionContext.data?.sessions,
    loggedWork: ((input.history ?? []) as GenerationInput["history"]).some(workout => workout.status === "completed"
      && workout.exercises.some(exercise => (exercise.performance?.recorded ?? 0) > 0)),
  });
  const rowing = rowingBaseline.data;
  const rowingSplit = rowing?.rower_pace_seconds_per_500m ??
    (rowing?.rower_distance_m >= 250 && rowing?.rower_time_seconds ? 500 * rowing.rower_time_seconds / rowing.rower_distance_m : null);
  const generationInput: GenerationInput = {
    ...input,
    requireGymProgramming,
    generatedExerciseCount: trainingSession ? PROGRAM_EXERCISE_COUNT : 7,
    programSession: trainingSession && decision ? { ...trainingSession, decision } : undefined,
    draftVariationSeed: data,
    todayReadiness: readiness,
    recentSessionContext: sessionContext.data,
    age: ageFromBirthYear(intake.data?.birth_year),
    dailyContext,
    rowingSplitSeconds: rowingSplit,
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
  if (!result.workout || result.workout.exercises.length !== generationInput.generatedExerciseCount) {
    await supabase.rpc("discard_incomplete_quality_draft", { target_prescription_id: data }).abortSignal(AbortSignal.timeout(5000));
    if (countError || count === null) return { ok: false, status: 503, canUseSavedWorkout: !trainingSession, message: "Ravoge could not check the recent generation count. Try again shortly." };
    if (count > 3) return { ok: false, status: 429, canUseSavedWorkout: !trainingSession, message: "Wait a minute before trying another workout draft." };
    const retryable = result.reason === "not_configured" || result.reason === "unavailable" || result.reason === "timeout";
    const providerStatus = "providerStatus" in result ? result.providerStatus : undefined;
    const message = "blocker" in result && result.blocker ? result.blocker :
      result.reason === "not_configured" ? "OpenAI is unconfigured for this Ravoge deployment. You can use the coach-built workout editor." :
      "quotaExhausted" in result && result.quotaExhausted ? "The OpenAI project has no generation quota available. You can use the coach-built workout editor." :
      providerStatus === 401 || providerStatus === 403 ? "OpenAI denied access for Ravoge. You can use the coach-built workout editor." :
      providerStatus === 404 ? "The configured OpenAI workout model is unavailable. You can use the coach-built workout editor." :
      providerStatus === 400 ? "OpenAI rejected the workout request. You can use the coach-built workout editor." :
      providerStatus === 429 ? "OpenAI is temporarily limiting workout requests. Try again shortly." :
      input.scheduledDurationMinutes && "issue" in result && result.issue === "duration" ?
        `The draft did not fit the ${input.scheduledDurationMinutes}-minute session. Generate again to get a workout that fits the time slot.` :
      "issue" in result && result.issue === "repeated_session" ?
        "Ravoge found a workout it already generated for this client. Try again for a different exercise lineup." :
      retryable ? "The workout generator did not finish. Try again shortly or use the coach-built workout editor. No workout was assigned." :
      "A verified workout could not be created from compatible gym programming. Review the intake and gym references, then try again. No workout was assigned.";
    return { ok: false, status: retryable ? 503 : 409, canUseSavedWorkout: !trainingSession, message };
  }
  const workout = { ...result.workout, exercises: result.workout.exercises.map(exercise => {
    const candidate = generationInput.candidates.find(item => item.id === exercise.libraryExerciseId);
    const protocol = exercise.protocol;
    if (!candidate?.equipment.includes("rower") || protocol?.measurement !== "time") return exercise;
    const notes = rowerTarget(rowingSplit, protocol.workSeconds ?? 0, protocol.targetRpe ?? exercise.targetRpe);
    return notes ? { ...exercise, notes } : exercise;
  }) };
  const { error: saveError } = await supabase.rpc("complete_pound_prescription", {
    target_prescription_id: data,
    expected_snapshot: input.snapshot,
    proposed_workout: workout,
    generation_details: {
      model: result.model,
      ...(generationInput.programSession ? { programSession: generationInput.programSession } : {}),
      ...("method" in result && result.method ? {method:result.method,providerIssue:result.providerIssue}:{}),
      ...(result.intelligence ? { intelligence: result.intelligence, sourceReviewIds: result.workout.sourceReviewIds ?? [] } : {}),
      ...("evidence" in result && result.evidence ? {evidence:result.evidence,provenanceAudit:result.workout.provenanceAudit,coachReview:result.workout.coachReview}:{}),
    },
  }).abortSignal(AbortSignal.timeout(5000));

  if (saveError) {
    console.warn("[Ravoge generation] database rejected draft", {
      issue: generationSaveIssue(saveError.message),
      code: /^[A-Z0-9]{5}$/.test(saveError.code ?? "") ? saveError.code : "transport",
    });
    await supabase.rpc("discard_incomplete_quality_draft", { target_prescription_id: data }).abortSignal(AbortSignal.timeout(5000));
    if (saveError.message === "Scheduled workout length changed. Generate a fresh draft") {
      return { ok: false, status: 409, message: "The appointment length changed. Reopen the session and generate a fresh draft." };
    }
    if (saveError.message === "Workout exercise lineup already generated for this client") {
      return { ok: false, status: 409, message: "Ravoge found a workout it already generated for this client. Try again for a different exercise lineup." };
    }
    if (saveError.message === "The original draft or its appointment changed") {
      return { ok: false, status: 409, message: "The draft or appointment changed during generation. Reopen the client’s plan to continue." };
    }
    return { ok: false, status: 409, canUseSavedWorkout: !trainingSession, message: "The training snapshot changed or validation failed. Review intake, restrictions and equipment, then create a fresh draft. Nothing was assigned." };
  }

  if (!replacement && (bookingId || initial.data?.bookingId)) {
    const {error:finishError}=await supabase.rpc("finish_booking_workout_draft",{target_prescription_id:data});
    if(finishError)return {ok:false,status:409,message:"The draft was generated but could not be confirmed. Reopen the scheduled session before trying again."};
  }
  return { ok: true, prescriptionId: data, generationIssue: "" };
}

function isUnavailableProgramming(message = "") {
  return message.startsWith("[") || /\b(?:intake|equipment|no compatible|not enough safe exercises)\b/i.test(message);
}
