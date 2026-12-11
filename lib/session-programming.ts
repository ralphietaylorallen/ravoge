import type { AssistedWorkout, GenerationInput } from "./workout-generation.ts";

export function ageFromBirthYear(birthYear:unknown,year=new Date().getUTCFullYear()):number|null {
  const value=Number(birthYear),age=year-value;
  return Number.isInteger(value)&&age>=18&&age<=110?age:null;
}

export function generationAge(input: Pick<GenerationInput, "age" | "intakeContext">): number | null {
  for (const age of [input.intakeContext?.age, input.age]) {
    if (typeof age === "number" && Number.isInteger(age) && age >= 18 && age <= 110) return age;
  }
  return null;
}
/** Compare executable targets, never names, explanatory prose or row order. */
export function repeatsRecentDraft(workout:Pick<AssistedWorkout,"exercises">,input:Pick<GenerationInput,"recentDrafts"|"generatedExerciseCount">):boolean {
  const signature=(e:NonNullable<GenerationInput["recentDrafts"]>[number]["exercises"][number])=>JSON.stringify([
    e.libraryExerciseId,e.sets,e.reps,e.restSeconds??0,e.protocol?.targetRpe??e.targetRpe??null,
    e.protocol?.block??"main",e.protocol?.format??"straight",e.protocol?.measurement??"reps",e.protocol?.workSeconds??null,
    e.protocol?.distance??null,e.protocol?.distanceUnit??null,e.protocol?.perSide??false,e.protocol?.intervalSeconds??null,e.protocol?.blockDurationSeconds??null,
  ]);
  const current=workout.exercises.map(signature).sort().join("|");
  const lineup = workout.exercises.map(exercise => exercise.libraryExerciseId).sort().join("|");
  return (input.recentDrafts ?? []).some(draft =>
    draft.exercises.length === workout.exercises.length &&
    (draft.exercises.map(signature).sort().join("|") === current ||
      (!!input.generatedExerciseCount && draft.exercises.map(exercise => exercise.libraryExerciseId).sort().join("|") === lineup)));
}
