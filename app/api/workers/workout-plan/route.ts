import { runWorkoutPlanDate, WORKOUT_ID, workoutWorkerClient } from "@/lib/workout-plan-worker";

export const maxDuration = 60;

export async function POST(request: Request) {
  const token = request.headers.get("authorization")?.match(/^Bearer ([\w.-]{20,12000})$/i)?.[1];
  if (!token) return Response.json({ error: "Coach authorization required." }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (typeof body?.batchId !== "string" || !WORKOUT_ID.test(body.batchId)
    || typeof body?.organizationId !== "string" || !WORKOUT_ID.test(body.organizationId)) {
    return Response.json({ error: "Workout plan unavailable." }, { status: 400 });
  }
  const supabase = workoutWorkerClient(token, body.organizationId);
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) return Response.json({ error: "Coach session expired." }, { status: 401 });
  try {
    const result = await runWorkoutPlanDate(supabase, data.user.id, body.organizationId, body.batchId);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.warn("[Ravoge workout batch] date progress unavailable");
    return Response.json({ error: "Workout plan progress could not be confirmed." }, { status: 503 });
  }
}
