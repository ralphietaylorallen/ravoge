import { validateProtocol } from "./workout-protocol.ts";

type ManualExercise = {
  exercise_name: string;
  library_exercise_id: string | null;
  sets: number;
  reps: number;
  rest_seconds: number | null;
  sort_order: number;
  prescription_details: unknown;
};

export type ManualCoachPlan = { workout_exercises: ManualExercise[] };
type Candidate = { id: string; name: string; canonicalName?: string | null };

function normalizedName(name: string) {
  return name.toLowerCase().replace(/\bmed ball\b/g, "medicine ball")
    .replace(/[^a-z0-9]/g, "").replace(/s$/, "");
}

export function projectManualCoachPlans(plans: ManualCoachPlan[] | undefined, candidates: Candidate[], keys: Map<string, string>) {
  const names = new Map<string, string | null>();
  for (const candidate of candidates) {
    for (const name of [candidate.name, candidate.canonicalName]) {
      if (!name) continue;
      const normalized = normalizedName(name);
      if (!normalized) continue;
      names.set(normalized, !names.has(normalized) || names.get(normalized) === candidate.id ? candidate.id : null);
    }
  }
  return (plans ?? []).slice(0, 5).flatMap(plan => {
    const groups = new Map<string, string | null>();
    const rows = [...plan.workout_exercises].sort((a, b) => a.sort_order - b.sort_order).slice(0, 30).map(row => {
      const candidateId = row.library_exercise_id ?? names.get(normalizedName(row.exercise_name));
      const exerciseKey = candidateId ? keys.get(candidateId) : undefined;
      let protocol;
      try {
        protocol = row.prescription_details ? validateProtocol(row.prescription_details) : null;
      } catch {
        protocol = null;
      }
      const group = protocol?.format === "superset" ? protocol.group : "";
      if (group) {
        const label = groups.has(group) ? groups.get(group) ?? null : `group_${groups.size + 1}`;
        groups.set(group, exerciseKey ? label : null);
      }
      return {
        exerciseKey,
        sets: row.sets,
        reps: protocol?.measurement === "time" ? null : row.reps,
        workSeconds: protocol?.workSeconds ?? null,
        restSeconds: row.rest_seconds,
        group,
      };
    });
    const sequence = rows.flatMap(({ group, ...row }) => row.exerciseKey ? [{
      ...row,
      superset: groups.get(group) ?? null,
      restSeconds: group && !groups.get(group) ? null : row.restSeconds,
    }] : []);
    return sequence.length ? [{ sequence }] : [];
  });
}
