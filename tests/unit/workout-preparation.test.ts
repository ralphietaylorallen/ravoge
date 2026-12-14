import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { savedWorkoutPreparation } from "../../lib/workout-preparation.ts";

function generationHarness(initial:Record<string,unknown>, options?: { planned?: boolean; needsSafetyReview?: boolean; needsInitialIntake?: boolean; error?: { code: string; message: string } }) {
 const calls:string[]=[];let providerCalls=0;
 const source=readFileSync(new URL('../../lib/create-workout-draft.ts',import.meta.url),'utf8');
 const exports:Record<string,(args:unknown)=>Promise<Record<string,unknown>>>={};
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
 new Function('require','exports',compiled)((name:string)=>{
   if(name==='server-only')return {};
   if(name.includes('workout-intelligence'))return {generateIntelligentWorkout:()=>{providerCalls++;throw new Error('Provider must not run for existing preparation');}};
   return {};
 },exports);
 const supabase={rpc(name:string){calls.push(name);return {abortSignal:async()=> name === "get_workout_generation_readiness"
   ? {data:{needsSafetyReview:options?.needsSafetyReview, ready: false, reasons: options?.needsInitialIntake ? ["Complete and save the Client intake and goals first."] : []},error:null}
   : {data:initial,error:options?.error??null}};}};

 const schedule = options?.planned ? { plannedFor: { date: "2027-01-12", time: "10:43" } } : { bookingId: 'dd000000-0000-4000-8000-000000000002' };
 return {run:()=>exports.createGeneratedWorkoutDraft({clientId:'dd000000-0000-4000-8000-000000000001',...schedule,userId:'coach',supabase}),calls,get providerCalls(){return providerCalls;}};
}
test("a missing programming record falls back to the saved-workout planner", async () => {
 const h = generationHarness({}, { planned: true, error: { code: "P0002", message: "query returned no rows" } });
 const result = await h.run();
 assert.equal(result.ok, false);
 assert.equal(result.canUseSavedWorkout, true);
 assert.deepEqual(h.calls, ["begin_planned_workout_draft"]);
 const denied = generationHarness({}, { planned: true, error: { code: "42501", message: "Assigned Coach access required" } });
 assert.equal((await denied.run()).canUseSavedWorkout, false);
});
test("a client awaiting their first intake can review a starter draft without an AI call", async () => {
 const h = generationHarness({}, { planned: true, needsInitialIntake: true,
   error: { code: "P0001", message: '["Complete and save the Client intake and goals first."]' } });
 assert.deepEqual(await h.run(), {
   ok: false, status: 409, canUseSavedWorkout: true, needsInitialIntake: true,
   message: "Save this client’s intake to generate a personalized workout.",
 });
 assert.equal(h.providerCalls, 0);
});
test("a restriction review points planned and booked generation back to Intake instead of loading a generic workout", async () => {
 for (const planned of [true, false]) {
   const h = generationHarness({}, { planned, needsSafetyReview: true, error: { code: "P0001", message: '["Review the latest intake."]' } });
   const result = await h.run();
   assert.equal(result.status, 409);
   assert.equal(result.intakeReviewRequired, true);
   assert.equal(result.canUseSavedWorkout, undefined);
   assert.equal(h.providerCalls, 0);
   assert.equal(h.calls.at(-1), "get_workout_generation_readiness");
 }
});
test('reopening a saved session draft does not regenerate or overwrite it',async()=>{
 const h=generationHarness({prescriptionId:'dd000000-0000-4000-8000-000000000003',reused:true});
 const result=await h.run();assert.equal(result.ok,true);assert.equal(result.prescriptionId,'dd000000-0000-4000-8000-000000000003');assert.equal(h.providerCalls,0);assert.deepEqual(h.calls,['begin_booking_workout_draft']);
});
test('repeat submission while preparation is running produces no second provider request',async()=>{
 const h=generationHarness({busy:true});const result=await h.run();assert.equal(result.ok,false);assert.equal(result.status,409);assert.equal(h.providerCalls,0);assert.equal(h.calls.length,1);
});
test('an existing assigned or manual workout opens without making a new draft',async()=>{
 const h=generationHarness({workoutId:'dd000000-0000-4000-8000-000000000004',reused:true});const result=await h.run();assert.equal(result.ok,true);assert.equal(result.workoutId,'dd000000-0000-4000-8000-000000000004');assert.equal(h.providerCalls,0);
});
test('saved edits preserve prescription details and instructions on reopening',()=>{
 const draft={title:'Tomorrow plan',instructions:'Coach edited this ahead',scheduledDate:'2026-11-20',duration:45,exercises:[{libraryExerciseId:'exercise-a',name:'Squat',sets:3,reps:7,load:125,loadUnit:'lb',notes:'Coach instruction',reason:'Goal',restSeconds:90,referenceLoadLb:'225',bandResistance:'light'}]};
 assert.deepEqual(savedWorkoutPreparation(JSON.parse(JSON.stringify(draft))),draft);
 assert.equal(savedWorkoutPreparation({title:'broken',exercises:[]}),null);
});
test('advance preparation has its own authenticated route and never fabricates a daily check-in',()=>{
 const route=readFileSync(new URL('../../app/api/coach/clients/[clientId]/sessions/[bookingId]/workout/route.ts',import.meta.url),'utf8');
 const helper=readFileSync(new URL('../../lib/create-workout-draft.ts',import.meta.url),'utf8');
 assert.match(route,/getVerifiedUser/);assert.match(route,/membership\?\.role!=="coach"/);assert.match(route,/new URL\(origin\)\.host!==host/);
 assert.doesNotMatch(route,/prepareTrainingSession|readiness:/);
 assert.match(helper,/const readiness = scheduled\s*&&\s*!dayOfSession\s*\?\s*null\s*:\s*input.todayReadiness/);
});

test("drafts bypass browser assignment validation, while assignment still validates required fields", () => {
 const form = readFileSync(new URL("../../components/prescription-review-form.tsx", import.meta.url), "utf8");
 assert.match(form, /<button[^>]*value="save-draft"[^>]*formNoValidate/);
 assert.doesNotMatch(form, /<button[^>]*value="(?:assign|save-and-open)"[^>]*formNoValidate/);
});
