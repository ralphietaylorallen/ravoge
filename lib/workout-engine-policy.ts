import type { GenerationInput } from "./workout-generation.ts";

export const WORKOUT_ENGINE_VERSION = "ravoge-workout-engine-2";

export function workoutTargetMinutes(input: Pick<GenerationInput, "duration" | "scheduledDurationMinutes">) {
  return input.scheduledDurationMinutes ?? ([30, 45, 60].includes(input.duration) ? input.duration : undefined);
}
