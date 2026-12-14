export type DailyTrainingContext = {
  daysUntilSession: number;
  sleep: { daysAgo: number; score: number }[];
  nutrition: { daysAgo: number; calories: number | null; proteinGrams: number | null }[];
  activity: { daysAgo: number; type: string; minutes: number; effort: number | null }[];
  recovery: { daysAgo: number; type: string; minutes: number }[];
};

export function trainingDayContext(
  lastDate: string,
  sessionDate: string,
  sleep: { log_date: string; score: number }[],
  nutrition: { log_date: string; calories: number | null; protein_grams: number | null }[],
  activity: { log_date: string; activity_type: string; duration_minutes: number; effort: number | null }[],
  recovery: { log_date: string; recovery_type: string; duration_minutes: number }[],
): DailyTrainingContext {
  const daysAfter = (later: string, earlier: string) => (Date.parse(later) - Date.parse(earlier)) / 86_400_000;
  const ago = (date: string) => daysAfter(lastDate, date);
  return {
    daysUntilSession: daysAfter(sessionDate, lastDate),
    sleep: sleep.map(row => ({ daysAgo: ago(row.log_date), score: row.score })),
    nutrition: nutrition.map(row => ({ daysAgo: ago(row.log_date), calories: row.calories, proteinGrams: row.protein_grams })),
    activity: activity.map(row => ({ daysAgo: ago(row.log_date), type: row.activity_type, minutes: row.duration_minutes, effort: row.effort })),
    recovery: recovery.map(row => ({ daysAgo: ago(row.log_date), type: row.recovery_type, minutes: row.duration_minutes })),
  };
}
