import "server-only";
import type { GenerationInput } from "./workout-generation.ts";
import { PROGRAM_EXERCISE_COUNT } from "./client-training-program.ts";
import { isMobilityExercise, isProgramAnchor, projectProgrammingLibrary } from "./programming-library.ts";
import { QualityValidationError, validateQualityWorkout } from "./workout-generation-quality.ts";
import { defaultProtocol, estimateWorkoutSeconds, type WorkoutProtocol } from "./workout-protocol.ts";
import { workoutTargetMinutes } from "./workout-engine-policy.ts";
import { workoutVariation } from "./workout-variation.ts";

type Candidate = GenerationInput["candidates"][number];
type DraftRow = {
  exerciseKey: string;
  protocol: WorkoutProtocol;
  sets: number;
  reps: number;
  restSeconds: number;
  notes: string;
  reason: string;
};

// Use the same compatibility, source and duration validators as assisted drafts.
export function generateProgramDraft(input: GenerationInput, coachPreference: (id: string) => number) {
  const session = input.programSession;
  const evidence = input.evidence;
  if (!session || !input.intelligence || input.generatedExerciseCount !== PROGRAM_EXERCISE_COUNT
      || input.restrictions.coachReviewed !== true || evidence?.mode !== "reviewed_cache"
      || !evidence.sources.length) return null;
  const structuredIntake = input.intakeContext?.version === 2;

  // Only a directly matched segment can receive gym credit.
  const references = input.references.slice(0, 3);
  const sourceByExercise = new Map<string, { referenceKey: string; segmentKey: string }>();
  for (const [index, reference] of references.entries()) {
    for (const segment of reference.segments ?? []) {
      for (const id of segment.exerciseIds) {
        if (!sourceByExercise.has(id)) sourceByExercise.set(id, { referenceKey: `reference_${index + 1}`, segmentKey: segment.key });
      }
    }
  }
  const aliases = new Map(input.candidates.map((candidate, index) => [candidate.id, `exercise_${index + 1}`]));
  const library = projectProgrammingLibrary(session, input.candidates, aliases);
  const available = input.candidates.filter(candidate => candidate.equipment.every(equipment => input.equipment.includes(equipment))
    && (!candidate.equipment.includes("turf") || input.facilities?.some(facility => facility.type === "turf"
      && facility.length * (facility.unit === "yards" ? 0.9144 : 1) >= 10))
    && (candidate.loadRuleSupported || sourceByExercise.has(candidate.id)));
  const recent = (input.recentDrafts ?? []).slice(0, 4).map(draft => new Set(draft.exercises.map(exercise => exercise.libraryExerciseId)));
  const proven = new Set(input.history.filter(workout => workout.status === "completed").flatMap(workout =>
    workout.exercises.flatMap(exercise => exercise.id && exercise.performance && exercise.performance.recorded > exercise.performance.problematic ? [exercise.id] : [])));
  const recovery = library.finisher.recoveryOnly;
  const reducedDose = session.decision?.mode === "recover" || session.decision?.mode === "hold";
  const targetMinutes = workoutTargetMinutes(input);
  const longerRecovery = session.decision?.mode === "recover" && targetMinutes === 60;
  const aerobic = session.emphasis === "Mobility and aerobic recovery";
  const effort = Math.min(6, input.intelligence.analysis.intensityCeiling, session.decision?.effortCeiling ?? 6);
  const variation = workoutVariation(input);
  const prep = (candidate: Candidate) => isMobilityExercise(candidate) || candidate.purposes?.includes("preparation") === true;
  const accessory = (candidate: Candidate) => candidate.purposes?.some(tag => ["accessory", "core", "stability"].includes(tag)) === true;

  for (let attempt = 0; attempt < 5; attempt++) {
    const used = new Set<string>();
    function pick(preferred: string[], compatible: (candidate: Candidate) => boolean, main = false) {
      const ranked = available.filter(candidate => !used.has(candidate.id) && compatible(candidate)).map(candidate => {
        const fromPlan = preferred.includes(aliases.get(candidate.id)!);
        const recentCost = recent.reduce((cost, draft, index) => cost + (draft.has(candidate.id) ? 8 - index * 2 : 0), 0);
        const score = (fromPlan ? 18 : 0) + (sourceByExercise.has(candidate.id) ? 6 : 0) + coachPreference(candidate.id)
          + (main && proven.has(candidate.id) ? 8 : 0) - (main ? 0 : recentCost)
          + (recovery && candidate.difficulty === "beginner" ? 4 : 0) + variation(String(attempt), [candidate.id]) * (attempt + 1);
        return { candidate, score };
      });
      ranked.sort((a, b) => b.score - a.score);
      const candidate = ranked[0]?.candidate;
      if (candidate) used.add(candidate.id);
      return candidate;
    }
    const finish = pick(library.finisher.options, candidate => candidate.measurement === "time"
      && (candidate.pattern === "conditioning" || (!longerRecovery && prep(candidate))));
    const anchor = pick(library.blockA.anchor, candidate => isProgramAnchor(candidate) || (aerobic && candidate.pattern === "conditioning"), true);
    const primer = pick(library.blockA.lowFatigueMobility, isMobilityExercise);
    const warmup = [pick(library.warmupMobility, prep), pick(library.warmupMobility, prep)];
    const support = pick(library.blockA.complementary, candidate => isProgramAnchor(candidate) && candidate.pattern !== anchor?.pattern);
    const extras = Array.from({ length: 4 }, (_, index) => pick(index === 0 ? library.blockB.trunk : library.blockB.accessory, accessory)
      ?? pick([], candidate => isProgramAnchor(candidate) && candidate.pattern !== anchor?.pattern));
    const selection = [...warmup, anchor, primer, support, ...extras, finish];
    if (selection.some(candidate => !candidate)) continue;
    const movements = selection as Candidate[];
    const anchorSets = reducedDose || session.phaseKind === "foundation" ? 2 : 3;
    const accessorySets = session.decision?.mode === "recover" ? 1 : 2;
    const anchorReps = session.adaptation === "strength_power" ? 6 : session.adaptation === "hypertrophy" ? 10 : 8;
    const usePair = !recovery && (session.adaptation === "preparation" || session.adaptation === "body_composition")
      && anchor?.measurement !== "time" && primer?.measurement !== "distance";
    const rows = movements.map((candidate, index): DraftRow => {
      const warm = index < 2;
      const last = index === movements.length - 1;
      const block = warm ? "warmup" : last ? recovery ? "cooldown" : "finisher" : index < 5 ? "strength" : "accessory";
      const measurement = warm ? "time" : candidate.measurement ?? "reps";
      const protocol = { ...defaultProtocol(measurement), block, perSide: candidate.laterality === "unilateral",
        targetRpe: warm || index === 3 || last ? Math.min(5, effort) : effort } satisfies WorkoutProtocol;
      if (warm) protocol.workSeconds = Math.round(session.blockMinutes.warmup * 24);
      if (last) protocol.workSeconds = session.blockMinutes.finisher * 60 - 30;
      if (usePair && (index === 2 || index === 3)) {
        protocol.format = "superset";
        protocol.group = "anchor-mobility";
      }
      const sets = warm || last ? 1 : index === 2 || index === 3 && usePair ? anchorSets : index < 5 ? 2 : accessorySets;
      const restSeconds = warm ? 20 : last || usePair && index === 2 ? 0 : index === 2 || index === 3 && usePair ? 110 : 70;
      return { exerciseKey: aliases.get(candidate.id)!, protocol, sets,
        reps: measurement === "reps" ? Math.min(index === 2 ? anchorReps : index === 3 ? 6 : 10, candidate.repMax ?? 20) : 1,
        restSeconds, notes: warm || last ? "Use an easy conversational pace. Slow down if you can’t speak in full sentences." : "Use controlled technique at the prescribed effort.",
        reason: warm ? "Prepare for the movement demands of this session." : last ? "Close the session with a manageable effort." : "Supports the emphasis and current training phase." };
    });
    if (!fitProgramTime(rows, targetMinutes, longerRecovery)) continue;

    const usedReferences = new Set<string>();
    const exercises = rows.map((row, index) => {
      const credit = sourceByExercise.get(movements[index].id);
      if (credit) usedReferences.add(credit.referenceKey);
      if (!structuredIntake) return row;
      return { ...row, provenance: { referenceKey: credit?.referenceKey ?? null, segmentKey: credit?.segmentKey ?? null,
        adaptation: "Adapted to the client’s scheduled session, experience and current training phase.",
        substitutionReason: credit ? "" : row.reason, evidenceIds: [evidence.sources[0].id] } };
    });
    try {
      return validateQualityWorkout(JSON.stringify({
        title: `${session.phaseName} · ${session.emphasis}`,
        rationale: "Built from the saved 12-week plan, current exercise restrictions and available equipment. The coach reviews dose and starting loads before assignment.",
        durationMinutes: targetMinutes ?? Math.min(input.duration, Math.max(20, Math.ceil(estimateWorkoutSeconds(rows) / 60))),
        exercises, sourceReferenceKeys: [...usedReferences],
        ...(structuredIntake ? { coachReview: {
          goalSupport: `${session.objective}. This session emphasizes ${session.emphasis.toLowerCase()}.`,
          weeklyPlan: Array.from({ length: input.frequency }, (_, index) => ({ day: index + 1,
            focus: index + 1 === session.day ? session.emphasis : "Follow the next emphasis in the saved weekly plan." })),
          injuryAdaptations: [], progression: session.instruction,
          regression: "Reduce the workload when the client cannot repeat the prescribed movement with controlled technique.",
          unresolvedQuestions: ["Confirm starting loads and the client’s current readiness before assignment."],
        } } : {}),
      }), input);
    } catch (error) {
      if (!(error instanceof QualityValidationError)) throw error;
    }
  }
  return null;
}

function fitProgramTime(rows: DraftRow[], duration: number | undefined, longerRecovery: boolean) {
  if (!duration) return true;
  // Keep the prescribed sets fixed. Allocate remaining appointment time to
  // recovery and setup, followed by low-effort finish time where appropriate.
  let remaining = duration * 60 - estimateWorkoutSeconds(rows);
  const resting = rows.filter(row => row.restSeconds >= 70);
  const restSets = resting.reduce((count, row) => count + row.sets, 0);
  const addRest = Math.max(-35, Math.min(80, Math.floor(remaining / restSets)));
  for (const row of resting) row.restSeconds += addRest;
  remaining = duration * 60 - estimateWorkoutSeconds(rows);
  const finish = rows.at(-1)!.protocol;
  const work = (finish.workSeconds ?? 0) + remaining;
  const maximumWork = longerRecovery ? 1200 : 720;
  if (finish.measurement !== "time" || work < 60 || work > maximumWork) return false;
  finish.workSeconds = work;
  return true;
}
