type BriefExercise = {
  exercise_name: string;
  prescription_details: { block?: string; format?: string } | null;
};

export function clientWorkoutBrief(exercises: BriefExercise[]) {
  const work = exercises.filter(item => !["warmup", "preparation", "cooldown"].includes(item.prescription_details?.block ?? ""));
  const strength = work.find(item => item.prescription_details?.block === "strength");
  const cardio = work.find(item => ["conditioning", "finisher"].includes(item.prescription_details?.block ?? "")
    && /bike|row|run|walk|ski|cardio|erg/i.test(item.exercise_name));
  const main = strength ?? work.find(item => item !== cardio);
  const trunk = work.find(item => item !== main && /plank|pallof|core|crunch|dead bug/i.test(item.exercise_name));
  if (!main && !cardio) return null;
  const label = strength ? (cardio ? "Strength + cardio" : "Strength") : cardio ? (main ? "Cardio + strength" : "Cardio") : "Training";
  const highlights = [main && `Main work: ${main.exercise_name}`, cardio && `Cardio: ${cardio.exercise_name}`, trunk && `Core: ${trunk.exercise_name}`].filter(Boolean);
  return { label, highlights: highlights.join(" · "), bring: cardio ? "Bring training shoes and water." : null };
}
