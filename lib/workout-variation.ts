import { createHash } from "node:crypto";
import { programBlockLabel } from "./client-training-program.ts";
import type { GenerationInput } from "./workout-generation.ts";

export function workoutVariation(input: Pick<GenerationInput, "intakeId" | "draftVariationSeed" | "programSession">) {
  const seed = JSON.stringify([input.intakeId, input.programSession?.sessionNumber, input.draftVariationSeed]);
  return (scope: string, names: readonly string[]) => createHash("sha256")
    .update(seed).update(JSON.stringify([scope, ...names])).digest().readUInt32BE(0) / 0x1_0000_0000;
}

export function rankProgramFinishers(input: GenerationInput, aliases: ReadonlyMap<string, string>, options: string[]) {
  const variation = workoutVariation(input);
  const byKey = new Map(input.candidates.map(candidate => [aliases.get(candidate.id), candidate]));
  return options.flatMap(key => {
    const candidate = byKey.get(key);
    if (!candidate) return [];
    const recentCost = (input.recentDrafts ?? []).reduce((cost, draft, index) => cost + (draft.exercises.some(row =>
      row.libraryExerciseId === candidate.id && programBlockLabel(row.protocol) === "Finisher") ? Math.max(1, 3 - index) : 0), 0);
    return [{ key, score: variation("finisher", [candidate.name]) - recentCost }];
  }).sort((a, b) => b.score - a.score).map(option => option.key);
}
