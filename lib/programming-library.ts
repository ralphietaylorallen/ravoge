import type { ProgramSession } from "./client-training-program.ts";
import type { GenerationInput } from "./workout-generation.ts";

type Candidate = GenerationInput["candidates"][number];
type MovementGroup = "squat" | "hinge" | "upperPush" | "upperPull" | "singleLeg" | "trunk" | "accessory" | "aerobic" | "recovery";

const movementGroups: Record<MovementGroup, readonly string[]> = {
  squat: ["Bodyweight Squat", "Box Squat", "Goblet Squat", "Leg Press", "Back Squat", "Front Squat"],
  hinge: ["Wall Hip Hinge", "Glute Bridge", "Kettlebell Deadlift", "Dumbbell RDL", "Romanian Deadlift", "Deadlift", "Hip Thrust"],
  upperPush: ["Wall Push-up", "Incline Push-up", "Push-up", "Dumbbell Bench Press", "Bench Press", "Dumbbell Shoulder Press"],
  upperPull: ["Band Row", "Chest-supported Dumbbell Row", "One-arm Dumbbell Row", "Seated Row", "Band Pulldown", "Lat Pulldown"],
  singleLeg: ["Split Squat", "Reverse Lunge", "Step-up", "Loaded Split Squat", "Loaded Step-up", "Single-leg Dumbbell RDL"],
  trunk: ["Dead Bug", "Bird Dog", "Front Plank", "Side Plank", "Standing Pallof Press"],
  accessory: ["Standing Calf Raise", "Side-lying Hip Abduction", "Hamstring Curl", "Band External Rotation", "Dumbbell Curl", "Cable Triceps Pressdown"],
  aerobic: ["Easy Walk", "Turf Walk", "Bike Conditioning", "Rower Conditioning", "Suitcase Carry", "Farmer Carry"],
  recovery: ["Easy Walk", "Easy Standing March", "Supine Breathing", "Seated Thoracic Rotation", "Wall Ankle Rock"],
};

const compatiblePairs: Partial<Record<MovementGroup, readonly string[]>> = {
  squat: ["Wall Ankle Rock", "Quadruped Rock-back", "Seated Hip Rotation"],
  hinge: ["Quadruped Rock-back", "Supine Active Hamstring Reach", "Seated Hip Rotation"],
  upperPush: ["Seated Thoracic Rotation", "Side-lying Open Book", "Wall Slide"],
  upperPull: ["Seated Thoracic Rotation", "Side-lying Open Book", "Wall Slide"],
  singleLeg: ["Wall Ankle Rock", "Standing Hip-flexor Rock", "Seated Hip Rotation"],
};

const weeklyExamples: Record<ProgramSession["emphasis"], readonly [MovementGroup, MovementGroup]> = {
  "Full body": ["squat", "upperPull"],
  "Full body · squat emphasis": ["squat", "upperPull"],
  "Full body · hinge emphasis": ["hinge", "upperPush"],
  "Upper body · push and pull": ["upperPush", "upperPull"],
  "Lower body · squat and hinge": ["squat", "hinge"],
  "Squat and upper pull": ["squat", "upperPull"],
  "Hinge and upper push": ["hinge", "upperPush"],
  "Unilateral work and trunk stability": ["singleLeg", "trunk"],
  "Mobility and aerobic recovery": ["aerobic", "trunk"],
};

const adaptationGuidance: Record<NonNullable<ProgramSession["adaptation"]>, string> = {
  preparation: "Use stable exercises and repeatable technique. Favor a dose that leaves room to practice movement control.",
  body_composition: "Use sustainable full-body work. Pace noncompeting pairs so they preserve technique and support conditioning.",
  hypertrophy: "Choose stable anchors and accessories that train the intended muscles. Use controlled repetitions and manageable volume.",
  strength_power: "Prioritize crisp main-movement sets and sufficient rest. Use a low-fatigue power exercise only when it fits the phase and client.",
};

export function isMobilityExercise(candidate?: Candidate) {
  return candidate?.pattern === "mobility" || candidate?.purposes?.includes("mobility") === true;
}

export function isProgramAnchor(candidate?: Candidate) {
  return !!candidate && !isMobilityExercise(candidate)
    && (candidate.purposes?.some(tag => tag === "strength" || tag === "hypertrophy" || tag === "power")
      || (!candidate.purposes?.some(tag => tag === "preparation" || tag === "accessory")
        && ["squat", "hinge", "horizontal_push", "vertical_push", "horizontal_pull", "vertical_pull", "unilateral", "power"].includes(candidate.pattern)));
}

export function programRecoveryFinish(session: ProgramSession) {
  return session.emphasis === "Mobility and aerobic recovery" || session.reassess || session.decision?.mode === "recover"
    || session.phaseKind === "intensification" || session.phaseKind === "transition";
}

export function projectProgrammingLibrary(session: ProgramSession, candidates: Candidate[], aliases: ReadonlyMap<string, string>) {
  // Only the current, already filtered canonical choices may appear in the example.
  const byName = new Map(candidates.flatMap(candidate => candidate.canonicalName
    ? [[candidate.canonicalName, aliases.get(candidate.id)!] as const] : []));
  const keys = (names: readonly string[]) => names.flatMap(name => byName.get(name) ?? []);
  const [anchor, support] = weeklyExamples[session.emphasis] ?? weeklyExamples["Full body"];
  const mobility = keys(compatiblePairs[anchor] ?? movementGroups.recovery);
  const recoveryFinish = programRecoveryFinish(session);

  return {
    guidance: adaptationGuidance[session.adaptation ?? "preparation"],
    warmupMobility: mobility,
    blockA: {
      anchor: keys(movementGroups[anchor]),
      complementary: keys(movementGroups[support]),
      lowFatigueMobility: mobility,
    },
    blockB: { trunk: keys(movementGroups.trunk), accessory: keys(movementGroups.accessory) },
    finisher: {
      recoveryOnly: recoveryFinish,
      options: keys(recoveryFinish ? movementGroups.recovery : movementGroups.aerobic),
    },
  };
}
