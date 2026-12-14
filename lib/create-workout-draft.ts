import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { WorkoutBuildOptions } from "@/lib/workout-build-options";

export type GeneratedWorkoutDraftResult =
  | { ok: true; prescriptionId: string; generationIssue: string; workoutId?: string; reused?: boolean }
  | { ok: false; status: number; message: string; intakeReviewRequired?: boolean; needsInitialIntake?: boolean; needsBirthYear?: boolean };

export async function createGeneratedWorkoutDraft({
  clientId, organizationId, bookingId, plannedFor, replaceDraftId, requestId, build, supabase,
}: {
  clientId: string;
  organizationId: string;
  bookingId?: string;
  plannedFor?: { date: string; time: string; durationMinutes?: 45 | 60 };
  replaceDraftId?: string;
  requestId?: string;
  build?: WorkoutBuildOptions;
  supabase: SupabaseClient;
}): Promise<GeneratedWorkoutDraftResult> {
  const { data, error } = await supabase.rpc("generate_catalog_workout", {
    target_org: organizationId,
    target_client: clientId,
    build: build ?? null,
    request_id: requestId ?? null,
    target_booking: bookingId ?? null,
    plan_date: plannedFor?.date ?? null,
    plan_time: plannedFor?.time ?? null,
    plan_duration: plannedFor?.durationMinutes ?? null,
    replace_draft: replaceDraftId ?? null,
  }).abortSignal(AbortSignal.timeout(15_000));

  if (error) {
    if (error.code === "42501") return { ok: false, status: 403, message: "Choose a client assigned to you." };
    if (/^P410[1-4]$/.test(error.code ?? "")) return {
      ok: false, status: 409, message: error.message,
      needsInitialIntake: error.code === "P4101",
      intakeReviewRequired: error.code === "P4102",
      needsBirthYear: error.code === "P4104",
    };
    console.warn("[Ravoge catalog workout] generation unavailable", { code: error.code || "transport" });
    return { ok: false, status: 503, message: "The workout couldn’t be prepared. Reopen the session and try again." };
  }
  if (!data?.prescriptionId && !data?.workoutId) return { ok: false, status: 503, message: "The workout generator is unavailable. Try again shortly." };
  return { ok: true, prescriptionId: data.prescriptionId ?? "", workoutId: data.workoutId,
    generationIssue: "", reused: data.reused === true };
}
