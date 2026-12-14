"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import type { ExecutionState } from "@/app/coach/workout-actions";

function refresh(id: string) { revalidatePath("/owner/clients/[clientId]/workouts/[workoutId]", "page"); revalidatePath("/owner"); revalidatePath("/client/profile"); revalidatePath("/client/my-day"); revalidatePath("/client/workouts"); revalidatePath("/client/progress"); revalidatePath("/coach/clients/[clientId]", "page"); revalidatePath("/owner/clients/[clientId]", "page"); revalidatePath(`/client/workouts/${id}`); revalidatePath("/client"); revalidatePath("/coach"); revalidatePath("/coach/workout-now"); revalidatePath("/coach/clients/[clientId]/workouts/[workoutId]", "page"); }
export async function playerSessionAction(role: "client" | "coach" | "owner", workoutId: string, _state: ExecutionState, form: FormData): Promise<ExecutionState> {
  const { supabase } = await requireRole(role);
  if (!/^[0-9a-f-]{36}$/i.test(workoutId)) return { status: "error", message: "Workout unavailable." };
  const intent = String(form.get("intent") ?? "");
  const difficulty = form.get("difficulty") ? Number(form.get("difficulty")) : null;
  const feedback = String(form.get("feedback") ?? "").trim() || null;
  const coachFinish = role === "coach" && intent === "finish";
  if (intent !== "start" && intent !== "finish") return { status: "error", message: "Workout action unavailable." };
  const values = { target_workout_id: workoutId, difficulty, feedback };
  const { error } = coachFinish
    ? await supabase.rpc("finish_coach_workout_now", {
      ...values,
      duration_minutes: form.get("duration") ? Number(form.get("duration")) : null,
      coach_notes: String(form.get("coachNotes") ?? "").trim() || null,
    })
    : await supabase.rpc("manage_quality_workout", { ...values, intent });
  if (error) return { status: "error", message: coachFinish
    ? "Workout could not be saved. Check that you’re still assigned to this client and try again."
    : intent === "start" ? "Workout could not be started. Refresh and try again."
      : "Workout could not be saved. Reopen the workout and try again." };
  refresh(workoutId);
  return { status: "success", message: coachFinish ? "Workout saved to coach history." : intent === "finish"
    ? "Workout saved."
    : "Workout started." };
}
export async function playerSetAction(role: "client" | "coach" | "owner", workoutId: string, setId: string, _state: ExecutionState, form: FormData): Promise<ExecutionState> {
  const { supabase } = await requireRole(role);
  if (![workoutId, setId].every(v => /^[0-9a-f-]{36}$/i.test(v))) return { status: "error", message: "Set unavailable." };
  const result = String(form.get("result") ?? "");
  const skipped = result === "missed";
  const value = (key: string) => !skipped && String(form.get(key) ?? "").trim() ? Number(form.get(key)) : null;
  const { error } = await supabase.rpc("record_quality_workout_set", { target_workout_id: workoutId, target_set_id: setId, result, performance: {
    reps: value("reps"), load: value("load"), loadUnit: "lb", seconds: value("seconds"), distance: value("distance"),
    ...(role === "client" ? { rpe: value("rpe") } : {}),
    ...(role === "coach" && form.get("coachEditRequest") ? {
      coachEditRequest: String(form.get("coachEditRequest")), expectedRecordedAt: form.get("expectedRecordedAt") || null,
    } : {}),
    pain: form.get("pain") === "yes", notes: String(form.get("notes") ?? "").trim(), substitutionId: skipped ? null : String(form.get("substitutionId") ?? "") || null,
  } });
  if (error) return { status: "error", message: error.code === "P4201"
    ? "This set changed on another screen. Reload before editing it again."
    : "Set couldn’t be saved. Check the values and try again." };
  refresh(workoutId);
  return { status: "success", message: "Set recorded." };
}

type AddSetState = ExecutionState & { addedSetId?: string };

export async function addCoachWorkoutSetAction(workoutId: string, exerciseId: string, lastSetNumber: number): Promise<AddSetState> {
  const { supabase } = await requireRole("coach");
  if (![workoutId, exerciseId].every(id => /^[0-9a-f-]{36}$/i.test(id)) || !Number.isInteger(lastSetNumber) || lastSetNumber < 1 || lastSetNumber >= 100) {
    return { status: "error", message: "This exercise cannot take another set." };
  }
  const { data, error } = await supabase.rpc("add_coach_workout_set", {
    target_workout_id: workoutId, target_exercise_id: exerciseId, expected_last_set_number: lastSetNumber,
  });
  if (error || typeof data !== "string") return { status: "error", message: "Set could not be added. Reopen the active workout and try again." };
  refresh(workoutId);
  return { status: "success", message: "Extra set added.", addedSetId: data };
}

export async function cancelActiveCoachWorkout(workoutId: string): Promise<ExecutionState> {
  const { supabase } = await requireRole("coach");
  if (!/^[0-9a-f-]{36}$/i.test(workoutId)) return { status: "error", message: "Workout unavailable." };
  const { error } = await supabase.rpc("cancel_active_coach_workout", { target_workout_id: workoutId });
  if (error) return { status: "error", message: "Could not cancel this workout. It may already have been completed." };
  refresh(workoutId);
  return { status: "success", message: "Workout cancelled. Your booking is still on the schedule." };
}
