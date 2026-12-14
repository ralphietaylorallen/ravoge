import { buildClientTrainingProgram, isTrainingProgramGoal, readClientTrainingProgram } from "./client-training-program.ts";
import { ageFromBirthYear, generationAge } from "./session-programming.ts";
import { localDateInTimeZone } from "./timezone.ts";
import type { GenerationInput } from "./workout-generation.ts";

type SavedIntake = {
  birth_year: number | null;
  custom_fields: unknown;
  created_at: string;
  preferred_training_days: string[] | null;
  recovery_perception: number | null;
  soreness_fatigue: number | null;
  sleep_quality: number | null;
  stress_level: number | null;
};

export function workoutClientContext(input: GenerationInput, intake: SavedIntake, timezone: string) {
  const age = generationAge({ intakeContext: input.intakeContext, age: ageFromBirthYear(intake.birth_year) });
  const plan = readClientTrainingProgram(intake.custom_fields) ?? (isTrainingProgramGoal(input.goal)
    ? buildClientTrainingProgram({
      startsOn: localDateInTimeZone(intake.created_at, timezone),
      goal: input.goal,
      sessionsPerWeek: input.frequency,
      sessionMinutes: input.duration,
      preferredDays: intake.preferred_training_days ?? [],
      experience: input.experience,
      recentWorkoutDays: input.intakeContext?.recentWorkoutDays ?? null,
      recovery: intake.recovery_perception,
      soreness: intake.soreness_fatigue,
      sleepQuality: intake.sleep_quality,
      stress: intake.stress_level,
    }) : null);
  return { age, plan, intakeFormat: input.intakeContext?.version === 2 ? "structured" : "legacy" };
}
