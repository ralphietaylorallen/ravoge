export function rowerTarget(secondsPer500m: number | null | undefined, workSeconds: number, targetRpe: number) {
  if (!secondsPer500m || secondsPer500m < 65 || secondsPer500m > 360 || workSeconds <= 0 || targetRpe > 6) return null;
  // A pacing suggestion for easy work, rounded toward a slower start.
  const easySplit = Math.ceil(secondsPer500m * 1.15 / 5) * 5;
  const pace = `${Math.floor(easySplit / 60)}:${String(easySplit % 60).padStart(2, "0")}`;
  return `Estimated starting pace: ${pace} / 500 m or slower. Keep the effort conversational.`;
}
