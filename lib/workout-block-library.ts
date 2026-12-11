import type { ProgramSession } from "./client-training-program.ts";

const upperPull = ["Band Row", "Seated Row", "One-arm Dumbbell Row", "Chest-supported Dumbbell Row", "Prone W Raise"];
const upperPush = ["Wall Push-up", "Incline Push-up", "Push-up", "Dumbbell Bench Press", "Incline Dumbbell Press"];
const hinges = ["Glute Bridge", "Kettlebell Deadlift", "Dumbbell RDL", "Romanian Deadlift", "Deadlift"];
const trunk = ["Dead Bug", "Bird Dog", "Front Plank", "Side Plank", "Standing Pallof Press"];
const hipsAndCalves = ["Standing Calf Raise", "Side-lying Hip Abduction", "Hamstring Curl", "Glute Bridge", "Single-leg Dumbbell RDL"];
const lowerPrep = ["Easy Standing March", "Wall Hip Hinge", "Bird Dog", "Dead Bug", "Supine Breathing"];
const lowerRange = ["Quadruped Rock-back", "Seated Hip Rotation", "Standing Hip-flexor Rock", "Seated Thoracic Rotation", "Side-lying Open Book"];

type BlockSlots = readonly [first: readonly string[], second: readonly string[], third: readonly string[]];
type Bucket = "strength" | "mobility" | "accessory";
type Focus = "squat" | "hinge" | "upper" | "lower" | "singleLeg";

// Each focus contributes 50 exercise combinations per bucket. The slots have
// roles: anchor/support/technique, warm-up/warm-up/primer, and three accessories.
const exerciseSlots: Record<Bucket, Record<Focus, BlockSlots>> = {
  strength: {
    squat: [["Bodyweight Squat", "Box Squat", "Goblet Squat", "Leg Press", "Back Squat"], upperPull, ["Glute Bridge", "Wall Hip Hinge"]],
    hinge: [hinges, upperPush, ["Standing Calf Raise", "Bodyweight Squat"]],
    upper: [upperPush, upperPull, ["Standing Pallof Press", "Front Plank"]],
    lower: [["Front Squat", "Leg Press", "Goblet Squat", "Bodyweight Squat", "Box Squat"], hinges, ["Split Squat", "Step-up"]],
    singleLeg: [["Split Squat", "Reverse Lunge", "Step-up", "Loaded Reverse Lunge", "Loaded Step-up"],
      ["Band Row", "Wall Push-up", "Prone W Raise", "Band Pulldown", "Dumbbell Shoulder Press"], ["Bird Dog", "Dead Bug"]],
  },
  mobility: {
    squat: [lowerPrep, lowerRange, ["Wall Ankle Rock", "Seated Ankle Rock"]],
    hinge: [lowerPrep, lowerRange, ["Supine Active Hamstring Reach", "Supported Hamstring Rock"]],
    lower: [lowerPrep, lowerRange, ["Supported Adductor Rock", "Supported Squat Rock"]],
    singleLeg: [lowerPrep, lowerRange, ["Supported Split-stance Ankle Rock", "Standing Hip Circle"]],
    upper: [["Easy Standing March", "Band Pull-apart", "Prone W Raise", "Wall Forearm Slide", "Supine Breathing"],
      ["Seated Thoracic Rotation", "Side-lying Open Book", "Wall Slide", "Standing Scapular Glide", "Supported Shoulder Reach"],
      ["Wall Scapular Clock", "Supine Serratus Reach"]],
  },
  accessory: {
    squat: [hipsAndCalves, trunk, ["Band External Rotation", "Prone T Raise"]],
    hinge: [hipsAndCalves, trunk, ["Wall Scapular Push-up", "Cable Triceps Pressdown"]],
    upper: [["Dumbbell Curl", "Cable Triceps Pressdown", "Band External Rotation", "Band Pull-apart", "Prone T Raise"],
      ["Band Row", "Wall Scapular Push-up", "Band Pulldown", "Seated Row", "Incline Push-up"], ["Dead Bug", "Standing Pallof Press"]],
    lower: [hipsAndCalves, trunk, ["Supported Single-leg Calf Raise", "Reverse Lunge"]],
    singleLeg: [["Split Squat", "Reverse Lunge", "Loaded Split Squat", "Side-lying Hip Abduction", "Step-up"],
      ["Prone W Raise", "Band External Rotation", "Band Pull-apart", "Band Row", "Wall Push-up"],
      ["Wall Tibialis Raise", "Suitcase Carry"]],
  },
};

type WorkoutBlock = { focus: Focus; movements: readonly [string, string, string] };
function buildWorkoutBlocks(bucket: Bucket): WorkoutBlock[] {
  return (Object.entries(exerciseSlots[bucket]) as [Focus, BlockSlots][]).flatMap(([focus, [first, second, third]]) =>
    first.flatMap(a => second.flatMap(b => third.map(c => ({ focus, movements: [a, b, c] as const })))),
  );
}

export const workoutBlockLibrary = {
  strength: buildWorkoutBlocks("strength"),
  mobility: buildWorkoutBlocks("mobility"),
  accessory: buildWorkoutBlocks("accessory"),
};

export const blockFocusForEmphasis: Record<ProgramSession["emphasis"], Focus | null> = {
  "Full body": "squat",
  "Full body · squat emphasis": "squat",
  "Full body · hinge emphasis": "hinge",
  "Upper body · push and pull": "upper",
  "Lower body · squat and hinge": "lower",
  "Squat and upper pull": "squat",
  "Hinge and upper push": "hinge",
  "Unilateral work and trunk stability": "singleLeg",
  "Mobility and aerobic recovery": null,
};
