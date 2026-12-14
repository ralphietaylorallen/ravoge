"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireRole, requireTrainerRole } from "@/lib/auth";

import { parsePoundBodyCompositionGoals } from "@/lib/intake-targets";
import { poundsToKilograms } from "@/lib/weight-units";
import { buildClientTrainingProgram, isTrainingAdaptation, readClientTrainingProgram } from "@/lib/client-training-program";
import { DEFAULT_ORGANIZATION_TIMEZONE, localDateInTimeZone } from "@/lib/timezone";
import { protocolsFromForm } from "@/lib/workout-protocol";
import { optionalStrengthAnchors } from "@/lib/starting-load";
import { INTAKE_GOALS, parseIntakeContext } from "@/lib/intake-history";
import { scheduledWorkoutTitle } from "@/lib/coach-workday";
import { isPlannedWorkoutLocation, PLANNED_WORKOUT_LOCATIONS, WORKOUT_EQUIPMENT_LIMIT } from "@/lib/planned-workout-location";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXPERIENCE_LEVELS = new Set(["beginner", "intermediate", "advanced"]);
const CONSISTENCY_LEVELS = new Set(["inconsistent", "building", "consistent"]);

export type WorkoutActionState = {
  message?: string;
  status: "idle" | "error" | "success";
};

type ExerciseInput = {
  load: string | null;
  name: string;
  notes: string | null;
  reps: number;
  sets: number;
};

function getStrings(formData: FormData, name: string) {
  return formData
    .getAll(name)
    .map((value) => (typeof value === "string" ? value.trim() : ""));
}

function parsePositiveInteger(value: string, maximum: number) {
  if (!/^\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= maximum
    ? number
    : null;
}

export async function createWorkoutAction(
  clientId: string,
  _state: WorkoutActionState,
  formData: FormData,
): Promise<WorkoutActionState> {
  const { supabase } = await requireRole("coach");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientId)) {
    return { message: "That client is not available.", status: "error" };
  }

  const titleValue = formData.get("title");
  const instructionsValue = formData.get("instructions");
  const scheduledDateValue = formData.get("scheduledDate");
  const title = typeof titleValue === "string" ? titleValue.trim() : "";
  const instructions = typeof instructionsValue === "string"
    ? instructionsValue.trim()
    : "";
  const scheduledDate = typeof scheduledDateValue === "string"
    ? scheduledDateValue
    : "";

  if (title.length < 2 || title.length > 120) {
    return { message: "Enter a workout name between 2 and 120 characters.", status: "error" };
  }
  if (instructions.length > 4000) {
    return { message: "Instructions must be 4,000 characters or fewer.", status: "error" };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate) || Number.isNaN(Date.parse(`${scheduledDate}T00:00:00Z`))) {
    return { message: "Choose a valid workout date.", status: "error" };
  }

  const names = getStrings(formData, "exerciseName");
  const sets = getStrings(formData, "exerciseSets");
  const reps = getStrings(formData, "exerciseReps");
  const loads = getStrings(formData, "exerciseLoad");
  const notes = getStrings(formData, "exerciseNotes");
  if (
    names.length < 1 ||
    names.length > 30 ||
    [sets, reps, loads, notes].some((values) => values.length !== names.length)
  ) {
    return { message: "Add between 1 and 30 complete exercises.", status: "error" };
  }

  const exercises: ExerciseInput[] = [];
  for (let index = 0; index < names.length; index += 1) {
    const parsedSets = parsePositiveInteger(sets[index], 100);
    const parsedReps = parsePositiveInteger(reps[index], 1000);
    const parsedLoad = loads[index] === "" ? null : Number(loads[index]);
    if (
      names[index].length < 1 ||
      names[index].length > 120 ||
      parsedSets === null ||
      parsedReps === null ||
      (parsedLoad !== null && (!Number.isFinite(parsedLoad) || parsedLoad < 0 || parsedLoad > 100000)) ||
      notes[index].length > 1000
    ) {
      return { message: `Check the values for exercise ${index + 1}.`, status: "error" };
    }
    exercises.push({
      load: parsedLoad === null ? null : String(parsedLoad),
      name: names[index],
      notes: notes[index] || null,
      reps: parsedReps,
      sets: parsedSets,
    });
  }

  const { error } = await supabase.rpc("create_workout_assignment_lb", {
    client_user_id: clientId,
    exercises,
    workout_instructions: instructions || null,
    workout_scheduled_date: scheduledDate,
    workout_title: title,
  });
  if (error) {
    return {
      message: "The workout could not be saved for this client. Confirm the assignment is still active.",
      status: "error",
    };
  }

  revalidatePath("/coach");
  revalidatePath(`/coach/clients/${clientId}`);
  return { message: "Workout assigned successfully.", status: "success" };
}


type PlannedExerciseInput = {
  name: string;
  sets: number;
  reps: number;
  load: string | null;
  notes: string | null;
  mode: "reps" | "time";
  durationSeconds: number | null;
  restSeconds: number | null;
  group: string | null;
};

function parsePlannedExercises(
  formData: FormData,
  prefix: "primary" | "secondary",
  names: string[],
  modes: string[],
): { exercises?: PlannedExerciseInput[]; error?: string } {
  const sets = getStrings(formData, `${prefix}ExerciseSets`);
  const reps = getStrings(formData, `${prefix}ExerciseReps`);
  const loads = getStrings(formData, `${prefix}ExerciseLoad`);
  const notes = getStrings(formData, `${prefix}ExerciseNotes`);
  const durations = getStrings(formData, `${prefix}ExerciseDurationSeconds`);
  const rests = getStrings(formData, `${prefix}ExerciseRestSeconds`);
  const groups = getStrings(formData, "exerciseGroup");
  const columns = [sets, reps, loads, notes, durations, rests];

  if (names.length < 1 || names.length > 30 || modes.length !== names.length || (groups.length && groups.length !== names.length) || columns.some((values) => values.length !== names.length)) {
    return { error: "Add between 1 and 30 complete exercises." };
  }

  const exercises: PlannedExerciseInput[] = [];
  for (let index = 0; index < names.length; index += 1) {
    const mode = modes[index] === "time" ? "time" : "reps";
    const group = groups[index] || null;
    const parsedSets = parsePositiveInteger(sets[index], 100);
    const parsedReps = mode === "time" ? 1 : parsePositiveInteger(reps[index], 1000);
    const parsedDuration = mode === "time" ? parsePositiveInteger(durations[index], 1200) : null;
    const parsedRest = rests[index] === "" ? null : Number(rests[index]);
    const parsedLoad = loads[index] === "" ? null : Number(loads[index]);

    if (
      (group !== null && !/^[1-9][0-9]?$/.test(group)) ||
      names[index].length < 1 || names[index].length > 120 ||
      parsedSets === null || parsedReps === null ||
      (mode === "time" && parsedDuration === null) ||
      (parsedLoad !== null && (!Number.isFinite(parsedLoad) || parsedLoad < 0 || parsedLoad > 100000)) ||
      (parsedRest !== null && (!Number.isInteger(parsedRest) || parsedRest < 0 || parsedRest > 1200)) ||
      notes[index].length > 1000
    ) {
      return { error: `Check the values for exercise ${index + 1} on the ${prefix === "primary" ? "first" : "second"} client tab.` };
    }

    exercises.push({
      name: names[index],
      sets: parsedSets,
      reps: parsedReps,
      load: parsedLoad === null ? null : String(parsedLoad),
      notes: notes[index] || null,
      mode,
      durationSeconds: parsedDuration,
      restSeconds: parsedRest,
      group,
    });
  }

  return { exercises };
}

export type PlannedWorkoutActionState = {
  message?: string;
  status: "idle" | "error" | "success";
  workoutId?: string;
};

export async function planWorkoutAction(
  _state: PlannedWorkoutActionState,
  formData: FormData,
): Promise<PlannedWorkoutActionState> {
  const { supabase } = await requireRole("coach");
  const clientId = String(formData.get("clientId") ?? "");
  const secondaryClientId = String(formData.get("secondaryClientId") ?? "").trim();

  if (!UUID_PATTERN.test(clientId)) return { status: "error", message: "Choose an assigned client." };
  if (secondaryClientId && (!UUID_PATTERN.test(secondaryClientId) || secondaryClientId === clientId)) {
    return { status: "error", message: "Choose a different assigned training partner." };
  }

  const notes = String(formData.get("instructions") ?? "").trim();
  const equipment = String(formData.get("plannedEquipment") ?? "").trim();
  const location = String(formData.get("plannedLocation") ?? "");
  if (location && !isPlannedWorkoutLocation(location)) return { status: "error", message: "Choose a workout location." };
  if (equipment.length > WORKOUT_EQUIPMENT_LIMIT) return { status: "error", message: "Shorten the equipment list." };
  const instructions = [equipment && `Equipment: ${equipment}`, notes].filter(Boolean).join("\n\n");
  const scheduledDate = String(formData.get("scheduledDate") ?? "");
  const scheduledTime = String(formData.get("scheduledTime") ?? "");

  if (instructions.length > 4000) return { status: "error", message: "Instructions must be 4,000 characters or fewer." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate) || Number.isNaN(Date.parse(`${scheduledDate}T00:00:00Z`))) {
    return { status: "error", message: "Choose a valid workout date." };
  }
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(scheduledTime);
  if (!timeMatch || Number(timeMatch[1]) > 23 || Number(timeMatch[2]) > 59) {
    return { status: "error", message: "Choose a valid workout time." };
  }
  const title = isPlannedWorkoutLocation(location)
    ? PLANNED_WORKOUT_LOCATIONS[location].title
    : scheduledWorkoutTitle(scheduledDate, scheduledTime);

  const names = getStrings(formData, "exerciseName");
  const modes = getStrings(formData, "exerciseMode");
  const primary = parsePlannedExercises(formData, "primary", names, modes);
  if (!primary.exercises) return { status: "error", message: primary.error || "Review the first client's workout." };

  let workoutId: string | undefined;
  let secondaryWorkoutId: string | undefined;
  let errorMessage = "";

  if (secondaryClientId) {
    const secondary = parsePlannedExercises(formData, "secondary", names, modes);
    if (!secondary.exercises) return { status: "error", message: secondary.error || "Review the training partner's workout." };

    const { data, error } = await supabase.rpc("create_paired_planned_workout_assignments_lb", {
      primary_client_user_id: clientId,
      secondary_client_user_id: secondaryClientId,
      workout_title: title,
      workout_instructions: instructions || null,
      workout_scheduled_date: scheduledDate,
      workout_scheduled_time: scheduledTime,
      primary_exercises: primary.exercises,
      secondary_exercises: secondary.exercises,
    });

    if (error) errorMessage = error.message;
    else if (data && typeof data === "object" && !Array.isArray(data)) {
      const result = data as Record<string, unknown>;
      workoutId = typeof result.primaryWorkoutId === "string" ? result.primaryWorkoutId : undefined;
      secondaryWorkoutId = typeof result.secondaryWorkoutId === "string" ? result.secondaryWorkoutId : undefined;
    }
  } else {
    const { data, error } = await supabase.rpc("create_planned_workout_assignment_lb", {
      client_user_id: clientId,
      workout_title: title,
      workout_instructions: instructions || null,
      workout_scheduled_date: scheduledDate,
      workout_scheduled_time: scheduledTime,
      exercises: primary.exercises,
    });
    if (error) errorMessage = error.message;
    else workoutId = typeof data === "string" ? data : undefined;
  }

  if (errorMessage || !workoutId || (secondaryClientId && !secondaryWorkoutId)) {
    return {
      status: "error",
      message: errorMessage.includes("already planned")
        ? "A workout is already planned for one of these clients at that date and time."
        : "The planned workout could not be saved. Confirm both clients are still assigned to you.",
    };
  }

  revalidatePath("/coach");
  revalidatePath("/coach/plan-workouts");
  revalidatePath(`/coach/clients/${clientId}`);
  if (secondaryClientId) revalidatePath(`/coach/clients/${secondaryClientId}`);
  revalidatePath("/client");
  if (formData.get("openAfterSave") === "yes") redirect(`/coach/clients/${clientId}/workouts/${workoutId}?mode=now`);

  return {
    status: "success",
    message: secondaryClientId
      ? `Paired workout planned for ${scheduledDate} at ${scheduledTime}. Each client keeps separate loads, reps and history.`
      : `Workout planned for ${scheduledDate} at ${scheduledTime}.`,
    workoutId,
  };
}

export type IntakeActionState = {
  message?: string;
  status: "idle" | "error" | "success";
};

function commaList(value: FormDataEntryValue | null) {
  return typeof value === "string"
    ? value.split(",").map((item) => item.trim()).filter(Boolean).slice(0, 30)
    : [];
}

function boundedNumber(value: FormDataEntryValue | null, minimum: number, maximum: number, optional = false) {
  if (optional && (value === null || value === "")) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= minimum && parsed <= maximum ? parsed : undefined;
}

export async function saveClientIntakeAction(
  clientId: string,
  _state: IntakeActionState,
  formData: FormData,
): Promise<IntakeActionState> {
  const { membership, supabase } = await requireRole("coach");
  if (!UUID_PATTERN.test(clientId)) return { message: "That client is not available.", status: "error" };
  const submissionId = String(formData.get("submissionId") ?? "");
  if (!UUID_PATTERN.test(submissionId)) return { status: "error", message: "Reload the intake form before saving." };

  const primaryGoal = INTAKE_GOALS.find(([goal]) => goal === formData.get("primaryGoal"))?.[0];
  let intakeContext;
  try { intakeContext = parseIntakeContext(formData); } catch(error) { return {status:"error",message:error instanceof Error?error.message:"Review your goals."}; }
  if (!primaryGoal || intakeContext.age === null || intakeContext.recentWorkoutDays === null) return {status:"error",message:"Choose one goal and enter age and recent workout frequency."};
  const bodyCompositionGoals = parsePoundBodyCompositionGoals(formData);
  if (!bodyCompositionGoals) return { message: "Review the optional body-composition targets and ranges.", status: "error" };
  // Only targets relevant to the selected goal enter the new version. Earlier
  // immutable versions retain their original targets and surgical history.
  if (primaryGoal !== "fat_loss") delete bodyCompositionGoals.weightKg;
  if (primaryGoal !== "fat_loss" && primaryGoal !== "body_recomposition") delete bodyCompositionGoals.bodyFatPercentage;
  if (primaryGoal !== "muscle_gain" && primaryGoal !== "body_recomposition") delete bodyCompositionGoals.skeletalMuscleMassKg;
  const secondaryGoal = "";
  const experienceLevel = String(formData.get("experienceLevel") ?? "");
  const recentConsistency = intakeContext.recentWorkoutDays===0?"inconsistent":intakeContext.recentWorkoutDays<3?"building":"consistent";
  const trainingFrequencyGoal = boundedNumber(formData.get("trainingFrequencyGoal"), 1, 7);
  const trainingYears = boundedNumber(formData.get("trainingYears"), 0, 80, true);
  const birthYear = new Date().getFullYear()-intakeContext.age;
  const sessionDurationMinutes = boundedNumber(formData.get("sessionDurationMinutes"), 20, 180);
  const sleepQuality = boundedNumber(formData.get("sleepQuality"), 1, 5);
  const stressLevel = boundedNumber(formData.get("stressLevel"), 1, 5);
  const recoveryPerception = boundedNumber(formData.get("recoveryPerception"), 1, 5);
  const sorenessFatigue = boundedNumber(formData.get("sorenessFatigue"), 1, 5);
  const strengthBaseline = boundedNumber(formData.get("strengthBaseline"), 1, 5, true);
  const conditioningBaseline = boundedNumber(formData.get("conditioningBaseline"), 1, 5, true);
  const mobilityBaseline = boundedNumber(formData.get("mobilityBaseline"), 1, 5, true);

  if (
    !EXPERIENCE_LEVELS.has(experienceLevel) || !CONSISTENCY_LEVELS.has(recentConsistency) ||
    !trainingFrequencyGoal || !sessionDurationMinutes || !sleepQuality || !stressLevel || !recoveryPerception || !sorenessFatigue ||
    !Number.isInteger(trainingFrequencyGoal) || !Number.isInteger(sessionDurationMinutes) || [trainingYears, strengthBaseline, conditioningBaseline, mobilityBaseline].includes(undefined)
  ) {
    return { message: "Review the required intake values and ranges.", status: "error" };
  }

  const text = (name: string, maximum = 4000) => {
    const value = String(formData.get(name) ?? "").trim();
    return value.slice(0, maximum);
  };
  const payload = {
    assessmentScores: {},
    avoidedExercises: commaList(formData.get("avoidedExercises")),
    birthYear: birthYear ?? "",
    coachNotes: text("coachNotes"),
    conditioningBaseline: conditioningBaseline ?? "",
    constraintTags: getStrings(formData, "constraintTags"),
    currentInjuries: text("currentInjuries"),
    customFields: { bodyCompositionGoals, intakeContext },
    experienceLevel,
    medicalCoachNotes: text("medicalCoachNotes"),
    mobilityBaseline: mobilityBaseline ?? "",
    movementLimitations: text("movementLimitations"),
    movementsToAvoid: commaList(formData.get("movementsToAvoid")),
    painAreas: commaList(formData.get("painAreas")),
    preferredExercises: commaList(formData.get("preferredExercises")),
    preferredTrainingDays: getStrings(formData, "preferredTrainingDays"),
    primaryGoal,
    recentConsistency,
    recoveryPerception,
    secondaryGoal,
    sessionDurationMinutes,
    sleepQuality,
    sorenessFatigue,
    strengthBaseline: strengthBaseline ?? "",
    stressLevel,
    trainingFrequencyGoal,
    trainingYears,
  };

  const baselineKeys = [
    "squatVariation", "squatOtherVariation", "squatLoadKg", "squatReps", "squatOneRmKg",
    "squatOneRmMethod", "squatNotes", "benchVariation", "benchLoadKg", "benchReps",
    "benchOneRmKg", "benchOneRmMethod", "benchNotes", "pullupStrictReps", "pullupMode",
    "pullupAdjustmentKg", "pullupNotes", "rowerDistanceM", "rowerTimeSeconds", "rowerCalories",
    "rowerPaceSecondsPer500m", "rowerAverageHeartRate", "rowerNotes", "versaDurationSeconds",
    "versaFeet", "versaCalories", "versaAverageHeartRate", "versaNotes",
  ] as const;
  const canonicalText = (key: string) => key.endsWith("Kg") ? String(poundsToKilograms(text(key.replace(/Kg$/, "Lb"), 40)) ?? "") : text(key, 1000);
  let baseline: Record<string, string>;
  try { baseline = Object.fromEntries(baselineKeys.map(key => [key, canonicalText(key)])); }
  catch { return { status: "error", message: "Enter finite measured weights in lb." }; }
  const requiredBaseline = ["squatVariation", "squatOneRmMethod", "benchVariation", "benchOneRmMethod", "pullupMode",
    ...["squat", "bench"].flatMap(key => baseline[`${key}OneRmMethod`] === "not_tested" ? [] : [`${key}LoadKg`, `${key}Reps`, `${key}OneRmKg`])];
  const incompleteConditioning =
    Boolean(baseline.rowerDistanceM) !== Boolean(baseline.rowerTimeSeconds) ||
    Boolean(baseline.versaDurationSeconds) !== Boolean(baseline.versaFeet) ||
    (!baseline.rowerDistanceM && ["rowerCalories", "rowerPaceSecondsPer500m", "rowerAverageHeartRate"].some(key => baseline[key])) ||
    (!baseline.versaFeet && ["versaCalories", "versaAverageHeartRate"].some(key => baseline[key]));
  if (requiredBaseline.some((key) => !baseline[key]) || incompleteConditioning ||
    (baseline.squatVariation === "other" && !baseline.squatOtherVariation) ||
    (baseline.pullupMode !== "bodyweight" && (!baseline.pullupStrictReps || !baseline.pullupAdjustmentKg)) ||
    (baseline.pullupMode === "bodyweight" && baseline.pullupAdjustmentKg)) {
    return { message: "Complete the fields for tests you measured. Leave unmeasured tests blank or select Not tested.", status: "error" };
  }
  const inbodyStatus = text("inbodyStatus", 20);
  if (!new Set(["pending", "completed"]).has(inbodyStatus)) return { message: "Choose an InBody status.", status: "error" };
  const inbodyKeys = ["testDate", "weightKg", "inbodyScore", "skeletalMuscleMassKg", "bodyFatMassKg", "bodyFatPercentage", "bmi", "visceralFatLevel", "ecwTbw", "bmrKcal"] as const;
  let inbody: Record<string, string>;
  try { inbody = inbodyStatus === "pending" ? { status: "pending" } : {
    status: "completed",
    ...Object.fromEntries(inbodyKeys.map((key) => [key, canonicalText(key === "testDate" ? "inbodyTestDate" : key)])),
  }; } catch { return { status: "error", message: "Enter finite InBody weights in lb." }; }
  if (inbodyStatus === "completed" && ["testDate", "weightKg", "bodyFatPercentage", "skeletalMuscleMassKg"].some((key) => !inbody[key])) {
    return { message: "A completed InBody needs a test date, weight, body-fat percentage and skeletal muscle mass.", status: "error" };
  }

  let strengthAnchors;
  try { strengthAnchors = optionalStrengthAnchors(formData); }
  catch (error) { return { status: "error", message: error instanceof Error ? error.message : "Review optional strength tests." }; }
  const [gym, current] = await Promise.all([
    supabase.from("organizations").select("timezone").eq("id", membership.organization_id)
      .abortSignal(AbortSignal.timeout(5000)).single(),
    supabase.from("client_intakes").select("custom_fields").eq("organization_id", membership.organization_id)
      .eq("client_user_id", clientId).order("version", { ascending: false }).limit(1)
      .abortSignal(AbortSignal.timeout(5000)).maybeSingle(),
  ]);
  if (gym.error || current.error) return { status: "error", message: "The gym schedule or previous intake could not be loaded. Try saving again." };
  const previousProgram = readClientTrainingProgram(current.data?.custom_fields);
  const selected = formData.get("trainingAdaptation");
  if (selected && !isTrainingAdaptation(selected)) {
    return { status: "error", message: "Choose a valid training emphasis." };
  }
  const trainingProgram = buildClientTrainingProgram({
    startsOn: localDateInTimeZone(new Date(), gym.data.timezone ?? DEFAULT_ORGANIZATION_TIMEZONE),
    previousProgram,
    coachSelectedAdaptation: isTrainingAdaptation(selected) ? selected : undefined,
    goal: primaryGoal,
    sessionsPerWeek: trainingFrequencyGoal,
    sessionMinutes: sessionDurationMinutes,
    preferredDays: payload.preferredTrainingDays,
    experience: experienceLevel,
    recentWorkoutDays: intakeContext.recentWorkoutDays,
    recovery: recoveryPerception,
    soreness: sorenessFatigue,
    sleepQuality,
    stress: stressLevel,
  });
  const { data: receipt, error } = await supabase.rpc("save_coach_intake", {
    baseline_payload: { ...baseline, pullupStrictReps: baseline.pullupStrictReps || null },
    inbody_payload: inbody,
    intake_payload: { ...payload, customFields: { ...payload.customFields, strengthAnchors, trainingProgram } },
    target_client_user_id: clientId,
    target_organization_id: membership.organization_id,
    submission_id: submissionId,
    review_restrictions: formData.get("reviewRestrictions") === "yes",
  }).abortSignal(AbortSignal.timeout(10000));
  if (error || typeof receipt?.intakeId !== "string") {
    console.warn("[Ravoge intake] save failed", { code: error?.code || "missing_intake_id" });
    const message = error?.message ?? "";
    return {
      status: "error",
      message: message.includes("Training days exceed") ? "Choose a training frequency within the gym’s open days."
        : message.includes("injury history") ? "Review the existing body-map history before marking no injuries."
        : message.includes("Skeletal muscle mass") ? "InBody skeletal muscle mass cannot exceed body weight."
        : /assign|active coach/i.test(message) ? "This client must be assigned to you before you can save their intake."
        : error?.code === "23514" ? "Check the measured values and ranges, then save again."
        : "Ravoge could not confirm the intake save. Your answers are still here. Try again.",
    };
  }

  revalidateClientIntake(clientId);
  revalidatePath("/client/profile");
  revalidatePath("/client/profile/intake");
  const query = new URLSearchParams({ tab: "intake", saved: receipt.intakeId });
  redirect(`/coach/clients/${clientId}?${query}#intake-evaluation`);
}

function revalidateClientIntake(clientId: string) {
  revalidatePath(`/coach/clients/${clientId}`);
  revalidatePath("/coach/workout-now");
  revalidatePath("/coach/plan-workouts");
}

export type GenerationActionState = { status: "idle" | "error"; message?: string };

export async function generatePrescriptionAction(clientId: string, _state: GenerationActionState): Promise<GenerationActionState> {
  void _state;
  await requireRole("coach");
  if (!UUID_PATTERN.test(clientId)) return {status:"error",message:"Client unavailable."};
  redirect(`/coach/workout-now?client=${clientId}`);
}

export async function confirmGenerationSafetyAction(clientId: string, intakeId: string, _state: IntakeActionState, form: FormData): Promise<IntakeActionState> {
  const { membership, supabase } = await requireRole("coach");
  if (!UUID_PATTERN.test(clientId) || !UUID_PATTERN.test(intakeId) || form.get("reviewRestrictions") !== "yes") {
    return { status: "error", message: "Check the box after reviewing the client’s current restrictions." };
  }
  const latest = await supabase.from("client_intakes").select("id")
    .eq("organization_id", membership.organization_id).eq("client_user_id", clientId)
    .order("version", { ascending: false }).limit(1).abortSignal(AbortSignal.timeout(5000)).maybeSingle();
  if (latest.error || latest.data?.id !== intakeId) {
    revalidateClientIntake(clientId);
    return { status: "error", message: "Open the latest intake and review its restrictions before confirming." };
  }
  const { error } = await supabase.rpc("confirm_intake_generation_safety", { target_intake_id: intakeId })
    .abortSignal(AbortSignal.timeout(5000));
  if (error) return { status: "error", message: "The restriction review could not be saved. Try again." };
  revalidateClientIntake(clientId);
  return { status: "success", message: "Training restrictions confirmed." };
}

export type PrescriptionActionState = {
  draftRevision?: number;
  message?: string;
  status: "idle" | "error" | "success";
};

export async function approvePrescriptionAction(
  clientId: string,
  prescriptionId: string,
  _state: PrescriptionActionState,
  formData: FormData,
): Promise<PrescriptionActionState> {
  const { supabase, membership, userId } = await requireTrainerRole();
  if (!UUID_PATTERN.test(clientId) || !UUID_PATTERN.test(prescriptionId)) {
    return { message: "That recommendation is not available.", status: "error" };
  }
  const title = String(formData.get("title") ?? "").trim();
  const instructions = String(formData.get("instructions") ?? "").trim();
  const scheduledDate = String(formData.get("scheduledDate") ?? "");
  const libraryIds = getStrings(formData, "libraryExerciseId");
  const sets = getStrings(formData, "exerciseSets");
  const reps = getStrings(formData, "exerciseReps");
  const loads = getStrings(formData, "exerciseLoad");
  const rests = getStrings(formData, "exerciseRest");
  const duration = Number(formData.get("estimatedDurationMinutes"));
  const notes = getStrings(formData, "exerciseNotes");
  const reasons = getStrings(formData, "exerciseReason");
  const columns = [sets, reps, loads, rests, notes, reasons];

  if (title.length < 2 || title.length > 120 || instructions.length > 4000 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate) || libraryIds.length < 1 || libraryIds.length > 30 ||
    columns.some((column) => column.length !== libraryIds.length) || !Number.isInteger(duration) || duration < (formData.get("quality") === "yes" ? 15 : 20) || duration > 180) {
    return { message: "Review the workout details and exercise rows.", status: "error" };
  }

  let protocols: ReturnType<typeof protocolsFromForm> | undefined;
  if (formData.get("quality") === "yes") {
    try { protocols = protocolsFromForm(formData, libraryIds.length); }
    catch { return { status: "error", message: "Review every block, format, measurement and timed/distance target before assignment." }; }
  }
  const exercises = libraryIds.map((libraryExerciseId, index) => ({
    libraryExerciseId,
    load: loads[index] || null,
    loadUnit: "lb",
    referenceLoadLb: getStrings(formData, "referenceLoadLb")[index] || null,
    bandResistance: getStrings(formData, "bandResistance")[index] || null,
    notes: notes[index] || null,
    reason: reasons[index] || null,
    reps: Number(reps[index]),
    restSeconds: rests[index] ? Number(rests[index]) : null,
    sets: Number(sets[index]),
    ...(protocols ? { protocol: protocols[index] } : {}),
  }));
  if (exercises.some((exercise) => !UUID_PATTERN.test(exercise.libraryExerciseId) ||
    !Number.isInteger(exercise.sets) || exercise.sets < 1 || exercise.sets > 100 ||
    !Number.isInteger(exercise.reps) || exercise.reps < 1 || exercise.reps > 1000)) {
    return { message: "One or more exercise values are invalid.", status: "error" };
  }

  const {data:currentDraft,error:draftError}=await supabase.from("generated_prescriptions").select("generation_context,original_recommendation,status").eq("id",prescriptionId).eq("organization_id",membership.organization_id).eq("coach_user_id",userId).eq("client_user_id",clientId).maybeSingle();
  if(draftError||!currentDraft)return {status:"error",message:"This saved draft is unavailable. Reopen the session."};
  const plannedDate = currentDraft.generation_context?.plannedDate;
  const plannedTime = currentDraft.generation_context?.plannedTime;
  const plannedSchedule = membership.role === "coach" && typeof plannedDate === "string" && typeof plannedTime === "string";
  if (plannedSchedule && (scheduledDate !== plannedDate || String(formData.get("scheduledTime") ?? "") !== plannedTime.slice(0, 5))) {
    return { status: "error", message: "Reopen Plan to choose the workout’s date and time." };
  }
  const expectedRevision=Number(formData.get("draftRevision")??0);
  if(!Number.isInteger(expectedRevision)||expectedRevision<0)return {status:"error",message:"Reopen this draft before saving."};
  if(formData.get("intent")==="save-draft") {
    if(currentDraft.status!=="draft")return {status:"error",message:"This workout has already been assigned."};
    const {data:library,error:libraryError}=await supabase.from("exercise_library").select("id,name").in("id",libraryIds);
    if(libraryError||!library||new Set(library.map(row=>row.id)).size!==new Set(libraryIds).size)return {status:"error",message:"One or more exercises are unavailable."};
    const original=Array.isArray(currentDraft.original_recommendation)?currentDraft.original_recommendation:[];
    const savedExercises=exercises.map((row,index)=>({
      ...original.find(previous=>previous.libraryExerciseId===row.libraryExerciseId),
      ...row,name:library.find(entry=>entry.id===row.libraryExerciseId)!.name,notes:notes[index]||null,reason:reasons[index]||"Coach-selected exercise",
    }));
    if(savedExercises.some(row=>row.load!==null&&(!Number.isFinite(Number(row.load))||Number(row.load)<0||Number(row.load)>100000)))return {status:"error",message:"Review the exercise weights before saving."};
    const {data:revision,error:saveError}=await supabase.rpc("save_workout_preparation",{target_prescription_id:prescriptionId,expected_revision:expectedRevision,coach_draft:{title,instructions,scheduledDate,duration,exercises:savedExercises}});
    if(saveError)return {status:"error",message:saveError.message.includes("another device")?"This draft changed on another device. Reopen it before saving.":"The draft could not be saved. Reopen the session and check its status."};
    revalidatePath(`/${membership.role}/clients/${clientId}`);
    revalidatePath(`/${membership.role}/clients/${clientId}/prescriptions/${prescriptionId}`);
    const bookedSessionId=currentDraft.generation_context?.preparedBookingId;
    if(typeof bookedSessionId==="string"&&UUID_PATTERN.test(bookedSessionId))revalidatePath(`/${membership.role}/clients/${clientId}/sessions/${bookedSessionId}`);
    revalidatePath(`/${membership.role}/schedule`);
    if (membership.role === "coach") {
      revalidatePath("/coach/plan-workouts");
      revalidatePath("/coach/workout-now");
    }
    return {status:"success",message:"Draft saved. You can leave and reopen it to edit before the session. Nothing has been assigned yet.",draftRevision:Number(revision)};
  }
  const prepared=Boolean(currentDraft.generation_context?.preparedBookingId)||Number(currentDraft.generation_context?.preparationRevision??0)>0;
  const approval={exercises,target_prescription_id:prescriptionId,workout_instructions:instructions||null,workout_scheduled_date:scheduledDate,workout_title:title,workout_duration_minutes:duration};
  const startNow = membership.role === "coach" && formData.get("intent") === "start";
  const {data:assignedWorkoutId,error}=membership.role === "coach"
    ? await supabase.rpc("commit_coach_workout", {
      ...approval, target_client_user_id: clientId, target_organization_id: membership.organization_id,
      workout_title: plannedSchedule ? scheduledWorkoutTitle(plannedDate, plannedTime) : title,
      expected_revision: expectedRevision, start_now: startNow,
    })
    : plannedSchedule
    ? await supabase.rpc("approve_scheduled_prescription", { ...approval, workout_title: scheduledWorkoutTitle(plannedDate, plannedTime), workout_scheduled_time: plannedTime, expected_revision: expectedRevision })
    : prepared
    ? await supabase.rpc("approve_prepared_prescription",{...approval,expected_revision:expectedRevision})
    : await supabase.rpc("approve_pound_prescription",approval);
  if (error) {
    const scheduledDuration = currentDraft.generation_context?.scheduledDurationMinutes;
    const message = error.message === "Start this workout on its scheduled day"
      ? "This workout is scheduled for a future date. Assign it now or start it on that day."
      : error.message === "Scheduled workout length changed. Generate a fresh draft"
      ? "The appointment length changed. Reopen the session to generate a fresh draft."
      : scheduledDuration && error.message === `Workout does not fit the scheduled ${scheduledDuration} minutes`
        ? `Adjust the exercise work and rest to fit the ${scheduledDuration}-minute session before assigning.`
        : error.message.includes("Calibration required")
        ? "Confirm the starting load for every marked exercise, then assign again."
      : error.message === "Coach-added exercise is missing a compatible gym reference"
          ? "An added exercise has no compatible gym reference. Choose a supported exercise or use the coach-built workout editor."
          : "The workout could not be assigned. Recheck equipment, constraints, and client access.";
    return { message, status: "error" };
  }

  const bookedSessionId=currentDraft.generation_context?.preparedBookingId;
  if(typeof bookedSessionId==="string"&&UUID_PATTERN.test(bookedSessionId))revalidatePath(`/${membership.role}/clients/${clientId}/sessions/${bookedSessionId}`);
  revalidatePath(`/${membership.role}/schedule`);
  revalidatePath(`/${membership.role}/clients/${clientId}`);
  revalidatePath(`/${membership.role}`);
  if (membership.role === "coach") revalidatePath("/coach/plan-workouts");
  revalidatePath("/client");
  revalidatePath("/client/schedule");
  if (membership.role === "coach") revalidatePath("/coach/workout-now");
  const clientPath = `/${membership.role}/clients/${clientId}`;
  const id = typeof assignedWorkoutId === "string" && UUID_PATTERN.test(assignedWorkoutId) ? assignedWorkoutId : null;
  if (membership.role === "coach") redirect(startNow && id ? `${clientPath}/workouts/${id}?mode=now`
    : `${clientPath}?tab=workouts&notice=prescription-assigned${id ? `#workout-${id}` : ""}`);
  redirect(id ? `${clientPath}/workouts/${id}` : `${clientPath}?notice=prescription-assigned`);
}
