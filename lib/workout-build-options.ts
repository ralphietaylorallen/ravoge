export const WORKOUT_SECTIONS = {
  warmup: "Warm up",
  strength: "Strength",
  accessory: "Accessories",
  core: "Core",
  conditioning: "Conditioning",
  mobility: "Mobility",
} as const;

export const STRENGTH_FOCUS = {
  full_body: "Full body",
  legs: "Legs",
  arms: "Arms",
  back: "Back",
} as const;

export type WorkoutSection = keyof typeof WORKOUT_SECTIONS;
export type StrengthFocus = keyof typeof STRENGTH_FOCUS;
export type WorkoutBuildOptions = {
  type: "strength" | "cardio";
  focus: StrengthFocus | null;
  duration: 45 | 60;
  sections: WorkoutSection[];
};

export function validateWorkoutBuildOptions(raw: unknown): WorkoutBuildOptions | null {
  if (!raw || typeof raw !== "object") return null;
  const { type, focus, duration, sections } = raw as WorkoutBuildOptions;
  if (duration !== 45 && duration !== 60 || !Array.isArray(sections) || sections.length < 3 || sections.length > 5 ||
    new Set(sections).size !== sections.length || sections.some(section => !Object.hasOwn(WORKOUT_SECTIONS, section))) return null;
  if (type === "cardio") {
    if (focus !== null || !sections.includes("conditioning")) return null;
  } else if (type !== "strength" || !focus || !Object.hasOwn(STRENGTH_FOCUS, focus) || !sections.includes("strength")) return null;
  return { type, focus, duration, sections };
}

export function defaultWorkoutOptions(goal?: string | null, duration?: number | null): WorkoutBuildOptions {
  return goal === "conditioning"
    ? { type: "cardio", focus: null, duration: duration === 60 ? 60 : 45, sections: ["warmup", "core", "conditioning", "mobility"] }
    : { type: "strength", focus: "full_body", duration: duration === 60 ? 60 : 45, sections: ["warmup", "strength", "accessory", "mobility"] };
}

export function workoutBuildHref(clientId: string, build: WorkoutBuildOptions | null) {
  const params = new URLSearchParams({ client: clientId });
  if (build) {
    params.set("type", build.type);
    if (build.focus) params.set("focus", build.focus);
    params.set("minutes", String(build.duration));
    params.set("sections", build.sections.join(","));
  }
  return `/coach/workout-now?${params}`;
}
