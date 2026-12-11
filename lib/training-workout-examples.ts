import { TRAINING_ADAPTATIONS, type ProgramSession } from "./client-training-program.ts";
import type { GenerationInput } from "./workout-generation.ts";
import { workoutVariation } from "./workout-variation.ts";

type Adaptation = NonNullable<ProgramSession["adaptation"]>;
type Phase = ProgramSession["phaseKind"];
type Track = "squat" | "hinge" | "upper" | "lower" | "singleLeg" | "recovery";
type Setup = "bodyweight" | "portable" | "gym";
type ExerciseOptions = readonly [anchor: string, support: string, accessory: string, finisher: string];

const tracks: Record<Track, {
  warmup: readonly [string, string]; mobility: string; trunk: string; accessories: readonly [string, string];
  setups: Record<Setup, ExerciseOptions>;
}> = {
  squat: {
    warmup: ["Easy Standing March", "Quadruped Rock-back"], mobility: "Wall Ankle Rock", trunk: "Dead Bug",
    accessories: ["Side-lying Hip Abduction", "Front Plank"],
    setups: {
      bodyweight: ["Bodyweight Squat", "Prone W Raise", "Standing Calf Raise", "Easy Walk"],
      portable: ["Goblet Squat", "Band Row", "Band External Rotation", "Suitcase Carry"],
      gym: ["Back Squat", "Chest-supported Dumbbell Row", "Hamstring Curl", "Bike Conditioning"],
    },
  },
  hinge: {
    warmup: ["Wall Hip Hinge", "Standing Hip-flexor Rock"], mobility: "Supine Active Hamstring Reach", trunk: "Bird Dog",
    accessories: ["Standing Calf Raise", "Front Plank"],
    setups: {
      bodyweight: ["Glute Bridge", "Wall Push-up", "Side-lying Hip Abduction", "Easy Walk"],
      portable: ["Dumbbell RDL", "Wall Push-up", "Band External Rotation", "Farmer Carry"],
      gym: ["Romanian Deadlift", "Dumbbell Bench Press", "Hamstring Curl", "Rower Conditioning"],
    },
  },
  upper: {
    warmup: ["Wall Slide", "Seated Thoracic Rotation"], mobility: "Side-lying Open Book", trunk: "Dead Bug",
    accessories: ["Side-lying Hip Abduction", "Glute Bridge"],
    setups: {
      bodyweight: ["Wall Push-up", "Prone W Raise", "Front Plank", "Easy Walk"],
      portable: ["Push-up", "Band Row", "Band External Rotation", "Farmer Carry"],
      gym: ["Dumbbell Bench Press", "Chest-supported Dumbbell Row", "Cable Triceps Pressdown", "Bike Conditioning"],
    },
  },
  lower: {
    warmup: ["Wall Ankle Rock", "Wall Hip Hinge"], mobility: "Quadruped Rock-back", trunk: "Front Plank",
    accessories: ["Side-lying Hip Abduction", "Standing Calf Raise"],
    setups: {
      bodyweight: ["Bodyweight Squat", "Glute Bridge", "Split Squat", "Easy Walk"],
      portable: ["Goblet Squat", "Dumbbell RDL", "Standing Pallof Press", "Suitcase Carry"],
      gym: ["Leg Press", "Hip Thrust", "Hamstring Curl", "Bike Conditioning"],
    },
  },
  singleLeg: {
    warmup: ["Easy Standing March", "Seated Hip Rotation"], mobility: "Standing Hip-flexor Rock", trunk: "Bird Dog",
    accessories: ["Side-lying Hip Abduction", "Front Plank"],
    setups: {
      bodyweight: ["Split Squat", "Glute Bridge", "Standing Calf Raise", "Easy Walk"],
      portable: ["Loaded Reverse Lunge", "Dumbbell RDL", "Standing Pallof Press", "Suitcase Carry"],
      gym: ["Loaded Step-up", "One-arm Dumbbell Row", "Hamstring Curl", "Turf Walk"],
    },
  },
  recovery: {
    warmup: ["Easy Standing March", "Seated Thoracic Rotation"], mobility: "Wall Ankle Rock", trunk: "Dead Bug",
    accessories: ["Side-lying Hip Abduction", "Prone W Raise"],
    setups: {
      bodyweight: ["Easy Walk", "Glute Bridge", "Standing Calf Raise", "Supine Breathing"],
      portable: ["Easy Walk", "Band Row", "Band External Rotation", "Supine Breathing"],
      gym: ["Bike Conditioning", "Incline Push-up", "Hamstring Curl", "Supine Breathing"],
    },
  },
};

const trackForEmphasis: Record<ProgramSession["emphasis"], Track> = {
  "Full body": "squat",
  "Full body · squat emphasis": "squat",
  "Full body · hinge emphasis": "hinge",
  "Upper body · push and pull": "upper",
  "Lower body · squat and hinge": "lower",
  "Squat and upper pull": "squat",
  "Hinge and upper push": "hinge",
  "Unilateral work and trunk stability": "singleLeg",
  "Mobility and aerobic recovery": "recovery",
};

const adaptationDoses: Record<Adaptation, { reps: number; restSeconds: number }> = {
  preparation: { reps: 8, restSeconds: 75 },
  body_composition: { reps: 12, restSeconds: 60 },
  hypertrophy: { reps: 10, restSeconds: 90 },
  strength_power: { reps: 6, restSeconds: 120 },
};
const phaseDose: Record<Phase, { sets: number; repsAdjustment: number; restAdjustment: number }> = {
  foundation: { sets: 2, repsAdjustment: 0, restAdjustment: 0 },
  accumulation: { sets: 3, repsAdjustment: 0, restAdjustment: 0 },
  intensification: { sets: 3, repsAdjustment: -2, restAdjustment: 30 },
  transition: { sets: 1, repsAdjustment: 0, restAdjustment: 0 },
};
const phasePreparation: Record<Track, Record<Phase, readonly string[]>> = {
  squat: { foundation: ["Quadruped Rock-back"], accumulation: ["Standing Hip-flexor Rock"],
    intensification: ["Wall Hip Hinge"], transition: ["Seated Hip Rotation"] },
  hinge: { foundation: ["Standing Hip-flexor Rock"], accumulation: ["Seated Hip Rotation"],
    intensification: ["Quadruped Rock-back"], transition: ["Wall Ankle Rock"] },
  upper: { foundation: ["Seated Thoracic Rotation"], accumulation: ["Prone W Raise", "Seated Thoracic Rotation"],
    intensification: ["Wall Push-up", "Seated Thoracic Rotation"], transition: ["Supine Active Hamstring Reach"] },
  lower: { foundation: ["Wall Hip Hinge"], accumulation: ["Standing Hip-flexor Rock"],
    intensification: ["Wall Hip Hinge"], transition: ["Seated Hip Rotation"] },
  singleLeg: { foundation: ["Seated Hip Rotation"], accumulation: ["Wall Ankle Rock"],
    intensification: ["Wall Hip Hinge"], transition: ["Seated Hip Rotation"] },
  recovery: { foundation: ["Seated Thoracic Rotation"], accumulation: ["Standing Hip-flexor Rock"],
    intensification: ["Side-lying Open Book"], transition: ["Seated Hip Rotation"] },
};
const adaptationSupport: Record<Adaptation, Record<Setup, readonly string[]>> = {
  preparation: { bodyweight: ["Dead Bug", "Bird Dog"], portable: ["Standing Pallof Press"], gym: ["Front Plank"] },
  body_composition: { bodyweight: ["Reverse Lunge", "Bodyweight Squat"], portable: ["Band Row", "Glute Bridge"], gym: ["Seated Row", "Step-up"] },
  hypertrophy: { bodyweight: ["Standing Calf Raise", "Prone W Raise"], portable: ["Dumbbell Curl", "Band External Rotation"],
    gym: ["Hamstring Curl", "Cable Triceps Pressdown"] },
  strength_power: { bodyweight: ["Side Plank", "Front Plank"], portable: ["Standing Pallof Press", "Side Plank"],
    gym: ["Side Plank", "Standing Pallof Press"] },
};
const roles = ["warmup", "warmup", "anchor", "mobility", "support", "trunk", "accessory", "accessory", "accessory", "finisher"] as const;
const powerAlternatives: Partial<Record<Track, string>> = {
  squat: "Low Squat Jump", lower: "Low Squat Jump", hinge: "Medicine Ball Scoop Toss", upper: "Medicine Ball Chest Pass",
};

export const trainingWorkoutExamples = (Object.keys(TRAINING_ADAPTATIONS) as Adaptation[]).flatMap(adaptation =>
  (Object.keys(phaseDose) as Phase[]).flatMap(phase => (Object.keys(tracks) as Track[]).flatMap(track =>
    (Object.keys(tracks[track].setups) as Setup[]).map(setup => {
      const day = tracks[track];
      const [anchor, support, accessory, finisher] = day.setups[setup];
      const cooldown = track === "recovery" || phase === "intensification" || phase === "transition";
      const dose = adaptationDoses[adaptation];
      const phaseTargets = phaseDose[phase];
      const finish = cooldown ? "Supine Breathing" : finisher;
      const base = [day.warmup[0], anchor, day.mobility, support, day.trunk, day.accessories[0], accessory, finish];
      const supplementary = track === "recovery" ? day.accessories[1]
        : adaptationSupport[adaptation][setup].find(name => !base.includes(name)) ?? day.accessories[1];
      const warmup = phasePreparation[track][phase].find(name => !base.includes(name) && name !== supplementary) ?? day.warmup[1];
      return {
        id: `${adaptation}-${phase}-${track}-${setup}`, adaptation, phase, track, setup, cooldown,
        pairAnchorWithMobility: !cooldown && (adaptation === "preparation" || adaptation === "body_composition"),
        powerPrimer: adaptation === "strength_power" && phase === "intensification" && setup === "gym"
          ? powerAlternatives[track] : undefined,
        movements: [day.warmup[0], warmup, anchor, day.mobility, support, day.trunk, day.accessories[0], supplementary,
          accessory, finish].map((name, index) => ({ name, role: roles[index] })),
        anchorDose: {
          sets: track === "recovery" ? 1 : phaseTargets.sets,
          reps: dose.reps + phaseTargets.repsAdjustment,
          restSeconds: dose.restSeconds + phaseTargets.restAdjustment,
        },
      };
    }),
  )),
);

function exampleRowDose(
  candidate: GenerationInput["candidates"][number], role: typeof roles[number], example: typeof trainingWorkoutExamples[number],
) {
  const easy = role === "warmup" || role === "mobility" || role === "finisher" || example.track === "recovery";
  const sets = role === "anchor" ? example.anchorDose.sets : easy || example.phase === "transition" ? 1 : 2;
  const reps = role === "anchor" ? example.anchorDose.reps : easy ? 6 : 10;
  const work = candidate.measurement === "time" ? { workSeconds: role === "finisher" ? 60 : 25 }
    : candidate.measurement === "distance" ? { distance: 10, distanceUnit: "yards" }
    : { reps: Math.min(reps, candidate.repMax ?? 20) };
  return { sets, ...work, perSide: candidate.laterality === "unilateral",
    restSeconds: role === "anchor" ? example.anchorDose.restSeconds : easy ? 20 : 60 };
}

export function matchTrainingWorkoutExamples(input: GenerationInput, aliases: ReadonlyMap<string, string>, finisherOptions: string[] = []) {
  const session = input.programSession;
  if (!session) return undefined;
  const track = trackForEmphasis[session.emphasis] ?? "squat";
  const phase = session.decision?.mode === "recover" ? "transition" : session.phaseKind;
  const saved = new Set(input.references.flatMap(reference => reference.segments?.flatMap(segment => segment.exerciseIds)
    ?? reference.rawStyle?.exerciseIds ?? reference.exercises.flatMap(exercise => exercise.libraryExerciseId ?? [])));
  const recentLineups = (input.recentDrafts ?? []).map(draft => new Set(draft.exercises.map(row => row.libraryExerciseId)));
  const recent = new Set(recentLineups.flatMap(lineup => [...lineup]));
  const compatible = new Map(input.candidates.flatMap(candidate => candidate.canonicalName
    ? [[candidate.canonicalName, candidate] as const] : []));
  const byKey = new Map(input.candidates.map(candidate => [aliases.get(candidate.id), candidate]));
  const finishers = finisherOptions.flatMap(key => byKey.get(key) ?? []);
  const variation = workoutVariation(input);

  return trainingWorkoutExamples.filter(example => example.adaptation === (session.adaptation ?? "preparation")
      && example.phase === phase && example.track === track)
    .flatMap(example => {
      const moves = example.movements.flatMap(({ name, role }) => {
        const candidate = compatible.get(name);
        return candidate ? [{ candidate, role }] : [];
      });
      if (moves.length !== example.movements.length) return [];
      const otherMoves = moves.slice(0, -1);
      const finish = [...finishers, moves[moves.length - 1].candidate].find(candidate =>
        !otherMoves.some(move => move.candidate.id === candidate.id) && !recentLineups.some(lineup =>
          lineup.size === moves.length && lineup.has(candidate.id) && otherMoves.every(move => lineup.has(move.candidate.id))));
      if (!finish) return [];
      moves[moves.length - 1] = { candidate: finish, role: "finisher" };
      const primer = example.powerPrimer ? compatible.get(example.powerPrimer) : undefined;
      return [{
        score: moves.reduce((score, { candidate }) => score + (saved.has(candidate.id) ? 2 : 0) - (recent.has(candidate.id) ? 1 : 0), 0)
          + variation("phase-example", [example.id]),
        example: { setup: example.setup, cooldown: example.cooldown, pairAnchorWithMobility: example.pairAnchorWithMobility,
          optionalPowerPrimer: primer && session.decision?.mode === "progress" ? aliases.get(primer.id) : undefined,
          movements: moves.map(({ candidate, role }) => ({ exerciseKey: aliases.get(candidate.id), role,
            exampleDose: exampleRowDose(candidate, role, example) })) },
      }];
    }).sort((a, b) => b.score - a.score).slice(0, 2).map(item => item.example);
}
