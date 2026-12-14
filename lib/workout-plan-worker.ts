import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createGeneratedWorkoutDraft } from "@/lib/create-workout-draft";
import { getSupabaseEnvironment } from "@/lib/supabase/env";

export const WORKOUT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function workoutWorkerClient(token: string, organizationId: string) {
  const { url, publishableKey } = getSupabaseEnvironment();
  return createClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}`, "x-ravoge-organization": organizationId, "x-ravoge-view": "coach" } },
  });
}

export async function runWorkoutPlanDate(supabase: SupabaseClient, userId: string, organizationId: string, batchId: string) {
  const { data: batch, error: batchError } = await supabase.from("workout_plan_batches").select("id")
    .eq("id", batchId).eq("organization_id", organizationId).eq("coach_user_id", userId).maybeSingle();
  if (batchError || !batch) return { more: false };
  const { data: task, error } = await supabase.rpc("claim_workout_plan_date", { target_batch_id: batchId });
  if (error) throw new Error("Workout plan could not be claimed.");
  if (!task) return { more: false };

  const result = await createGeneratedWorkoutDraft({
    clientId: task.clientId, organizationId, userId, supabase, requireGymProgramming: true,
    plannedFor: { date: task.date, time: task.time, durationMinutes: task.durationMinutes },
  });
  // A disconnected request can leave an active planned draft lease. Release this
  // job's lease and let a later retry recover the date via its canonical slot.
  const failure = result.ok ? null : result.needsBirthYear ? "birth_year" : result.intakeReviewRequired ? "intake_review"
    : result.needsInitialIntake ? "intake_missing" : result.status === 429 ? "rate_limit"
    : result.status >= 500 ? "request_unavailable" : "generation";
  const { error: finishError } = await supabase.rpc("finish_workout_plan_date", {
    target_batch_id: batchId, target_lease_id: task.leaseId,
    draft_id: result.ok && !result.workoutId ? result.prescriptionId : null,
    assigned_id: result.ok ? result.workoutId ?? null : null,
    failure,
  });
  if (finishError) throw new Error("Workout plan progress could not be confirmed.");
  return { more: result.ok };
}
