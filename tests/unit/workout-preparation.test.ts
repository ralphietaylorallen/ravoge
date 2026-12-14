import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { savedWorkoutPreparation } from "../../lib/workout-preparation.ts";

function generationHarness(data: unknown, error: unknown = null) {
 const calls: { name: string; args: Record<string, unknown> }[] = [];
 const source = readFileSync(new URL("../../lib/create-workout-draft.ts", import.meta.url), "utf8");
 const exports: Record<string, (args: unknown) => Promise<Record<string, unknown>>> = {};
 const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
 new Function("require", "exports", compiled)(() => ({}), exports);
 const supabase = { rpc(name: string, args: Record<string, unknown>) {
   calls.push({ name, args });
   return { abortSignal: async () => ({ data, error }) };
 } };
 return { calls, run: (input: Record<string, unknown> = {}) => exports.createGeneratedWorkoutDraft({
   clientId: "client", organizationId: "gym", supabase, ...input,
 }) };
}

test("all workout preparation modes delegate to the catalog RPC", async () => {
 for (const input of [{ bookingId: "booking" }, { plannedFor: { date: "2027-01-12", time: "10:43" } }, { requestId: "request" }]) {
   const harness = generationHarness({ prescriptionId: "saved", reused: true });
   const result = await harness.run(input);
   assert.equal(result.prescriptionId, "saved");
   assert.equal(result.reused, true);
   assert.deepEqual(harness.calls.map(call => call.name), ["generate_catalog_workout"]);
 }
});

test("unavailable generation and incomplete intake fail without a second generation path", async () => {
 const review = generationHarness(null, { code: "P4102", message: "Review intake" });
 assert.deepEqual(await review.run(), { ok: false, status: 409, message: "Review intake",
   needsInitialIntake: false, intakeReviewRequired: true, needsBirthYear: false });
 const unavailable = generationHarness(null);
 assert.equal((await unavailable.run()).status, 503);
 assert.equal(unavailable.calls.length, 1);
});

test('saved edits preserve prescription details and instructions on reopening',()=>{
 const draft={title:'Tomorrow plan',instructions:'Coach edited this ahead',scheduledDate:'2026-11-20',duration:45,exercises:[{libraryExerciseId:'exercise-a',name:'Squat',sets:3,reps:7,load:125,loadUnit:'lb',notes:'Coach instruction',reason:'Goal',restSeconds:90,referenceLoadLb:'225',bandResistance:'light'}]};
 assert.deepEqual(savedWorkoutPreparation(JSON.parse(JSON.stringify(draft))),draft);
 assert.equal(savedWorkoutPreparation({title:'broken',exercises:[]}),null);
});
test('advance preparation has its own authenticated route and never fabricates a daily check-in',()=>{
 const route=readFileSync(new URL('../../app/api/coach/clients/[clientId]/sessions/[bookingId]/workout/route.ts',import.meta.url),'utf8');
 assert.match(route,/getVerifiedUser/);assert.match(route,/membership\?\.role!=="coach"/);assert.match(route,/new URL\(origin\)\.host!==host/);
 assert.doesNotMatch(route,/prepareTrainingSession|readiness:/);
});

test("drafts bypass browser assignment validation, while assignment still validates required fields", () => {
 const form = readFileSync(new URL("../../components/prescription-review-form.tsx", import.meta.url), "utf8");
 assert.match(form, /<button[^>]*value="save-draft"[^>]*formNoValidate/);
 assert.doesNotMatch(form, /<button[^>]*value="(?:assign|save-and-open)"[^>]*formNoValidate/);
});
