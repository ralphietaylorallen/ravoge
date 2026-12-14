import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { isGeneratedWorkoutDuration } from "../../lib/planned-workout-duration.ts";
import { validLocalDate } from "../../lib/coach-availability.ts";

const clientId = "fe000000-0000-4000-8000-000000000003";
function harness({ role = "coach", workoutId, generationFailure, rotationDenied = false }: { role?: string; workoutId?: string; generationFailure?: { status: number; canUseSavedWorkout?: boolean; needsInitialIntake?: boolean }; rotationDenied?: boolean } = {}) {
  const calls: { name: string; args: unknown[] }[] = [];
  let rotation = 0;
  const supabase = { rpc(name: string, args: unknown) {
    calls.push({ name, args: [args] });
    assert.equal(name, "advance_saved_workout_planner_rotation");
    assert.deepEqual(args, { target_gym_id: "gym", target_client_id: clientId });
    return { abortSignal: async () => rotationDenied ? { data: null, error: { code: "42501" } } : { data: ++rotation, error: null } };
  } };
  const modules: Record<string, unknown> = {
    "next/server": { NextResponse: { json: (body: unknown, options: { status: number }) => Response.json(body, options) } },
    "@/lib/auth": { getVerifiedUser: async () => ({ supabase, userId: "coach" }), getActiveMembership: async () => ({ role, organization_id: "gym" }) },
    "@/lib/coach-availability": { validLocalDate },
    "@/lib/planned-workout-duration": { isGeneratedWorkoutDuration },
    "@/lib/create-workout-draft": { async createGeneratedWorkoutDraft(args: unknown) {
      calls.push({ name: "generate", args: [args] });
      if (generationFailure) return { ok: false, message: "Generation failed", ...generationFailure };
      return { ok: true, prescriptionId: "draft", workoutId, generationIssue: "" };
    } },
  };
  const exports: Record<string, unknown> = {};
  const source = readFileSync("app/api/coach/clients/[clientId]/workouts/plan/route.ts", "utf8");
  new Function("require", "exports", ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(
    (name: string) => { assert.ok(modules[name], name); return modules[name]; }, exports,
  );
  return { calls, run: (body: Record<string, unknown> = { date: "2027-01-05", time: "09:30" }, origin = "https://ravoge.com") =>
    (exports.POST as (request: Request, context: unknown) => Promise<Response>)(
      new Request("https://ravoge.com/api/plan", { method: "POST", headers: { host: "ravoge.com", origin }, body: JSON.stringify(body) }),
      { params: Promise.resolve({ clientId }) },
    ) };
}

test("Plan generates for the selected client, date and time and returns to scheduled review", async () => {
  const h = harness();
  const response = await h.run();
  assert.equal(response.status, 201);
  assert.equal((await response.json()).url, `/coach/clients/${clientId}/prescriptions/draft?mode=plan`);
  const generation = h.calls.find(call => call.name === "generate")?.args[0] as { clientId: string; organizationId: string; plannedFor: { date: string; time: string } };
  assert.deepEqual(generation.plannedFor, { date: "2027-01-05", time: "09:30" });
  assert.equal(generation.organizationId, "gym");
  assert.equal(generation.clientId, clientId);
  assert.ok(!h.calls.some(call => call.name.includes("training_readiness")));
});

test("Plan reopens an existing workout and falls back to a saved-source preview for programming failures", async () => {
  const existing = harness({ workoutId: "existing" });
  assert.equal((await (await existing.run()).json()).url, `/coach/clients/${clientId}/workouts/existing`);
  for (const status of [409, 429, 503]) {
    const h = harness({ generationFailure: { status, canUseSavedWorkout: true } });
    const response = await h.run();
    assert.equal(response.status, 200);
    assert.equal((await response.json()).url, `/coach/plan-workouts?client=${clientId}&date=2027-01-05&time=09%3A30&edit=saved&rotation=1#workout-editor`);
    assert.deepEqual(h.calls.map(call => call.name), ["generate", "advance_saved_workout_planner_rotation"]);
    assert.match((await (await h.run()).json()).url, /edit=saved&rotation=2#workout-editor$/);
  }
  assert.equal((await harness({ generationFailure: { status: 409 } }).run()).status, 409);
  assert.equal((await harness({ generationFailure: { status: 409, canUseSavedWorkout: true }, rotationDenied: true }).run()).status, 403);
});

test("Plan sends the selected duration and does not substitute an untimed preview", async () => {
  const h = harness({ generationFailure: { status: 409, canUseSavedWorkout: true } });
  const slot = { date: "2027-01-05", time: "09:30" };
  for (const durationMinutes of [45, 60]) assert.equal((await h.run({ ...slot, durationMinutes })).status, 409);
  assert.equal((await h.run({ ...slot, durationMinutes: 30 })).status, 400);
  assert.deepEqual(h.calls.map(call => (call.args[0] as { plannedFor: unknown }).plannedFor), [
    { ...slot, durationMinutes: 45 }, { ...slot, durationMinutes: 60 },
  ]);
});

test("Generate Workout opens a gym starter draft for clients awaiting their first intake", async () => {
  for (const durationMinutes of [45, 60]) {
    const h = harness({ generationFailure: { status: 409, canUseSavedWorkout: true, needsInitialIntake: true } });
    const body = { date: "2027-01-05", time: "09:30", durationMinutes, regenerate: true };
    const response = await h.run(body);
    assert.equal(response.status, 200);
    const { url } = await response.json();
    const review = new URL(url, "https://ravoge.com");
    assert.equal(review.searchParams.get("duration"), String(durationMinutes));
    assert.equal(review.searchParams.get("edit"), "saved");
    assert.equal(review.hash, "#workout-editor");
    assert.deepEqual(h.calls.map(call => call.name), ["generate", "advance_saved_workout_planner_rotation"]);
    const alternative = await h.run({ ...body, anotherSavedWorkout: true, regenerate: false });
    assert.match((await alternative.json()).url, new RegExp(`rotation=2&duration=${durationMinutes}#workout-editor$`));
  }
});

test("Generate another workout moves to the next saved draft without running AI", async () => {
  const h = harness();
  const response = await h.run({ date: "2027-01-05", time: "09:30", anotherSavedWorkout: true });
  assert.equal(response.status, 200);
  assert.match((await response.json()).url, /edit=saved&rotation=1#workout-editor$/);
  assert.deepEqual(h.calls.map(call => call.name), ["advance_saved_workout_planner_rotation"]);
});

test("Plan rejects other roles, foreign origins and invalid dates or times before generation", async () => {
  for (const role of ["client", "owner"]) assert.equal((await harness({ role }).run()).status, 403);
  const foreign = harness();
  assert.equal((await foreign.run(undefined, "https://other.example")).status, 403);
  assert.equal(foreign.calls.length, 0);
  for (const body of [{ date: "2027-02-30", time: "09:30" }, { date: "2027-01-05", time: "24:00" }]) {
    const h = harness();
    assert.equal((await h.run(body)).status, 400);
    assert.equal(h.calls.length, 0);
  }
});

test("a planned replacement carries the exact draft the coach reviewed", async () => {
  const h = harness();
  const slot = { date: "2027-01-05", time: "09:30", durationMinutes: 45 };
  const replaceDraftId = "fe000000-0000-4000-8000-000000000004";
  assert.equal((await h.run(slot)).status, 201);
  assert.equal((await h.run({ ...slot, replaceDraftId })).status, 201);
  assert.equal((await h.run({ ...slot, replaceDraftId: "invalid" })).status, 400);
  assert.deepEqual(h.calls.map(call => (call.args[0] as { replaceDraftId?: string }).replaceDraftId), [undefined, replaceDraftId]);
});
