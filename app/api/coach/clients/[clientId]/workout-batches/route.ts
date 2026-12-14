import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getActiveMembership, getVerifiedUser } from "@/lib/auth";
import { validLocalDate } from "@/lib/coach-availability";
import { isGeneratedWorkoutDuration } from "@/lib/planned-workout-duration";
import { runWorkoutPlanDate, WORKOUT_ID, workoutWorkerClient } from "@/lib/workout-plan-worker";

export const maxDuration = 60;

function reply(body: Record<string, unknown>, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function readBatch(db: SupabaseClient, organizationId: string, clientId: string, batchId?: string) {
  const batches = db.from("workout_plan_batches").select("id,paused,workout_plan_dates(session_date,status,prescription_id,workout_id,failure_code,lease_until)")
    .eq("organization_id", organizationId).eq("client_user_id", clientId);
  const { data, error } = await (batchId ? batches.eq("id", batchId) : batches.order("updated_at", { ascending: false }).limit(1)).maybeSingle();
  if (error) throw new Error("Workout plan could not be loaded.");
  if (!data) return null;
  const draftIds = data.workout_plan_dates.flatMap(row => row.prescription_id ? [row.prescription_id] : []);
  const assigned = draftIds.length ? await db.from("generated_prescriptions").select("id,workout_assignment_id")
    .in("id", draftIds).eq("status", "assigned") : { data: [] };
  const assignmentIds = new Map((assigned.data ?? []).map(row => [row.id, row.workout_assignment_id]));
  return { ...data, workout_plan_dates: data.workout_plan_dates.map(row => ({ ...row,
    workout_id: row.workout_id ?? assignmentIds.get(row.prescription_id) ?? null,
  })).sort((a, b) => a.session_date.localeCompare(b.session_date)) };
}

type Context = { params: Promise<{ clientId: string }> };

export async function GET(request: Request, { params }: Context) {
  const { clientId } = await params;
  if (!WORKOUT_ID.test(clientId)) return reply({ error: "Client unavailable." }, 404);
  const { supabase, userId } = await getVerifiedUser();
  if (!userId) return reply({ error: "Sign in to open your workout plan." }, 401);
  const membership = await getActiveMembership(userId, supabase);
  if (membership?.role !== "coach") return reply({ error: "Coach access required." }, 403);
  const batchId = new URL(request.url).searchParams.get("batch");
  if (batchId && !WORKOUT_ID.test(batchId)) return reply({ error: "Workout plan unavailable." }, 404);
  try {
    return reply({ batch: await readBatch(supabase, membership.organization_id, clientId, batchId ?? undefined) });
  } catch {
    return reply({ error: "Workout plan could not be loaded. Try again." }, 503);
  }
}

export async function POST(request: Request, { params }: Context) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (origin && (!URL.canParse(origin) || new URL(origin).host !== host)) return reply({ error: "Open Ravoge directly to plan workouts." }, 403);
  const { clientId } = await params;
  if (!WORKOUT_ID.test(clientId)) return reply({ error: "Client unavailable." }, 404);
  const { supabase, userId } = await getVerifiedUser();
  if (!userId) return reply({ error: "Sign in to plan workouts." }, 401);
  const membership = await getActiveMembership(userId, supabase);
  if (membership?.role !== "coach") return reply({ error: "Coach access required." }, 403);
  const organizationId = membership.organization_id;
  const body = await request.json().catch(() => null);
  let batchId: string;
  try {
    if (body?.action === "start") {
      if (!Array.isArray(body.dates) || body.dates.length < 1 || body.dates.length > 12
        || body.dates.some((date: unknown) => typeof date !== "string" || !validLocalDate(date))
        || typeof body.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.time)
        || !isGeneratedWorkoutDuration(body.durationMinutes)) {
        return reply({ error: "Choose up to 12 upcoming dates and a 45- or 60-minute session." }, 400);
      }
      const { data, error } = await supabase.rpc("start_workout_plan_batch", { target_organization_id: organizationId,
        target_client_user_id: clientId, workout_dates: body.dates, workout_time: body.time, workout_minutes: body.durationMinutes });
      if (error || typeof data !== "string") return reply({ error: "Choose valid future dates for an assigned client." }, error?.code === "42501" ? 403 : 422);
      batchId = data;
    } else {
      if (body?.action !== "pause" && body?.action !== "resume" || typeof body?.batchId !== "string"
        || !WORKOUT_ID.test(body.batchId)) return reply({ error: "Workout plan unavailable." }, 400);
      batchId = body.batchId;
      if (!await readBatch(supabase, organizationId, clientId, batchId)) return reply({ error: "Workout plan unavailable." }, 404);
    }
    const pause = body.action === "pause";
    const { error } = await supabase.rpc("set_workout_plan_paused", { target_batch_id: batchId, pause });
    if (error) return reply({ error: "Workout plan could not be updated." }, 503);
    const batch = await readBatch(supabase, organizationId, clientId, batchId);
    if (!batch || pause || batch.workout_plan_dates.every(row => row.status === "saved")) return reply({ batch });

    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return reply({ batch, error: "Plan saved. Sign in again to continue it." }, 401);
    const token = session.access_token;
    const requestOrigin = new URL(request.url).origin;
    const workerOrigin = /^https:\/\/deploy-preview-\d+--ravoge\.netlify\.app$/.test(requestOrigin) ? requestOrigin
      : /^https:\/\/(www\.)?ravoge\.com$/.test(requestOrigin) ? "https://ravoge.com" : null;
    if (workerOrigin) {
      const started = await fetch(`${workerOrigin}/.netlify/functions/workout-plan-background`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ batchId, organizationId }), signal: AbortSignal.timeout(6000), redirect: "error",
      }).catch(() => null);
      if (started?.status !== 202) return reply({ batch, error: "Plan saved. Select Resume to start the background work." }, 503);
    } else if (["localhost", "127.0.0.1"].includes(new URL(request.url).hostname)) {
      after(async () => {
        try {
          const worker = workoutWorkerClient(token, organizationId);
          for (let step = 0; step < 12; step++) if (!(await runWorkoutPlanDate(worker, userId, organizationId, batchId)).more) break;
        } catch { console.warn("[Ravoge workout batch] local plan paused"); }
      });
    } else {
      return reply({ batch, error: "Plan saved. Open ravoge.com to resume it." }, 503);
    }
    return reply({ batch }, 202);
  } catch {
    return reply({ error: "The plan response was interrupted. Reload to check saved progress." }, 503);
  }
}
