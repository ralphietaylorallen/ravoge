import { BLOCKS, FORMATS, type WorkoutProtocol } from "./workout-protocol.ts";

type ExerciseDose = {
  sets: number;
  reps: number;
  restSeconds: number | null;
  targetRpe: number | null;
  protocol: Partial<Pick<WorkoutProtocol, "block" | "format" | "measurement" | "workSeconds" | "distance" | "distanceUnit" | "intervalSeconds" | "blockDurationSeconds" | "perSide">> | null;
};

export type CoachWorkoutHistory = {
  source: "approved_workout" | "saved_draft";
  changes: { exerciseId: string; action: "added" | "removed" | "adjusted"; dose?: ExerciseDose }[];
};

type SavedPrescription = {
  status: string;
  original_recommendation: unknown;
  final_prescription: unknown;
  coach_draft: unknown;
};

function exerciseDoses(value: unknown): Map<string, ExerciseDose> {
  const exercises = new Map<string, ExerciseDose>();
  if (!Array.isArray(value)) return exercises;
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
  for (const row of value) {
    if (!row || typeof row.libraryExerciseId !== "string" || !Number.isInteger(row.sets) || !Number.isInteger(row.reps)) continue;
    const p = row.protocol;
    exercises.set(row.libraryExerciseId, {
      sets: row.sets,
      reps: row.reps,
      restSeconds: number(row.restSeconds),
      targetRpe: number(p?.targetRpe ?? row.targetRpe),
      protocol: p ? {
        block: BLOCKS.includes(p.block) ? p.block : undefined,
        format: FORMATS.includes(p.format) ? p.format : undefined,
        measurement: ["reps", "time", "distance"].includes(p.measurement) ? p.measurement : undefined,
        workSeconds: number(p.workSeconds), distance: number(p.distance),
        distanceUnit: ["meters", "yards"].includes(p.distanceUnit) ? p.distanceUnit : undefined,
        intervalSeconds: number(p.intervalSeconds), blockDurationSeconds: number(p.blockDurationSeconds),
        perSide: typeof p.perSide === "boolean" ? p.perSide : undefined,
      } : null,
    });
  }
  return exercises;
}

export function coachWorkoutHistory(rows: SavedPrescription[]): CoachWorkoutHistory[] {
  return rows.flatMap(row => {
    const draft = row.coach_draft as { exercises?: unknown } | null;
    const approved = row.status === "assigned";
    const final = approved ? row.final_prescription : row.status === "draft" ? draft?.exercises : null;
    if (!Array.isArray(final) || !final.length) return [];

    const original = exerciseDoses(row.original_recommendation);
    const edited = exerciseDoses(final);
    if (!original.size || !edited.size) return [];
    const changes: CoachWorkoutHistory["changes"] = [];
    for (const [exerciseId, dose] of edited) {
      const prior = original.get(exerciseId);
      if (!prior || JSON.stringify(prior) !== JSON.stringify(dose)) {
        changes.push({ exerciseId, action: prior ? "adjusted" : "added", dose });
      }
    }
    for (const exerciseId of original.keys()) {
      if (!edited.has(exerciseId)) changes.push({ exerciseId, action: "removed" });
    }
    return changes.length ? [{ source: approved ? "approved_workout" : "saved_draft", changes }] : [];
  });
}

export function projectCoachWorkoutHistory(history: CoachWorkoutHistory[] | undefined, aliases: Map<string, string>) {
  const seen = new Set<string>();
  return (history ?? []).flatMap(session => {
    const changes = session.changes.flatMap(({ exerciseId, action, dose }) => {
      const exerciseKey = aliases.get(exerciseId);
      if (!exerciseKey || seen.has(exerciseKey)) return [];
      seen.add(exerciseKey);
      return [{ exerciseKey, action, dose }];
    });
    return changes.length ? [{ source: session.source, changes }] : [];
  });
}
