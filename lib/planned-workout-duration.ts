export const GENERATED_WORKOUT_DURATIONS = [45, 60] as const;

export function isGeneratedWorkoutDuration(value: unknown): value is (typeof GENERATED_WORKOUT_DURATIONS)[number] {
  return value === 45 || value === 60;
}
