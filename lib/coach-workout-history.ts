import { BLOCKS, FORMATS, type WorkoutProtocol } from "./workout-protocol.ts";

type ExerciseDose = {
  sets: number;
  reps: number;
  restSeconds: number | null;
  targetRpe: number | null;
  protocol: Partial<Pick<WorkoutProtocol, "block" | "format" | "measurement" | "workSeconds" | "distance" | "distanceUnit" | "intervalSeconds" | "blockDurationSeconds" | "perSide">> | null;
};

type ExercisePosition = { exerciseId: string; block?: WorkoutProtocol["block"]; occurrence: number };

export type CoachWorkoutHistory = {
  source: "approved_workout" | "saved_draft";
  changes: (ExercisePosition & { action: "added" | "removed" | "adjusted"; dose?: ExerciseDose })[];
};

type SavedPrescription = {
  status: string;
  original_recommendation: unknown;
  final_prescription: unknown;
  coach_draft: unknown;
};

function exerciseDoses(value: unknown) {
  const exercises = new Map<string, { position: ExercisePosition; dose: ExerciseDose }>();
  if (!Array.isArray(value)) return exercises;
  const counts = new Map<string, number>();
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
  for (const row of value) {
    if (!row || typeof row.libraryExerciseId !== "string" || !Number.isInteger(row.sets) || !Number.isInteger(row.reps)) continue;
    const p = row.protocol;
    const block = BLOCKS.includes(p?.block) ? p.block as WorkoutProtocol["block"] : undefined;
    const exerciseId = row.libraryExerciseId as string;
    const group = JSON.stringify([exerciseId, block]);
    const occurrence = (counts.get(group) ?? 0) + 1;
    counts.set(group, occurrence);
    const position = { exerciseId, block, occurrence };
    const dose: ExerciseDose = {
      sets: row.sets,
      reps: row.reps,
      restSeconds: number(row.restSeconds),
      targetRpe: number(p?.targetRpe ?? row.targetRpe),
      protocol: p ? {
        block,
        format: FORMATS.includes(p.format) ? p.format : undefined,
        measurement: ["reps", "time", "distance"].includes(p.measurement) ? p.measurement : undefined,
        workSeconds: number(p.workSeconds), distance: number(p.distance),
        distanceUnit: ["meters", "yards"].includes(p.distanceUnit) ? p.distanceUnit : undefined,
        intervalSeconds: number(p.intervalSeconds), blockDurationSeconds: number(p.blockDurationSeconds),
        perSide: typeof p.perSide === "boolean" ? p.perSide : undefined,
      } : null,
    };
    exercises.set(JSON.stringify([exerciseId, block, occurrence]), { position, dose });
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
    for (const [key, { position, dose }] of edited) {
      const prior = original.get(key);
      if (!prior || JSON.stringify(prior.dose) !== JSON.stringify(dose)) {
        changes.push({ ...position, action: prior ? "adjusted" : "added", dose });
      }
    }
    for (const [key, { position }] of original) {
      if (!edited.has(key)) changes.push({ ...position, action: "removed" });
    }
    return changes.length ? [{ source: approved ? "approved_workout" : "saved_draft", changes }] : [];
  });
}

export function projectCoachWorkoutHistory(history: CoachWorkoutHistory[] | undefined, aliases: Map<string, string>) {
  const seen = new Set<string>();
  return (history ?? []).flatMap(session => {
    const changes = session.changes.flatMap(({ exerciseId, action, block, occurrence, dose }) => {
      const exerciseKey = aliases.get(exerciseId);
      if (!exerciseKey) return [];
      const rowKey = JSON.stringify([exerciseKey, block, occurrence]);
      if (seen.has(rowKey)) return [];
      seen.add(rowKey);
      return [{ exerciseKey, action, block, occurrence, dose }];
    });
    return changes.length ? [{ source: session.source, changes }] : [];
  });
}
