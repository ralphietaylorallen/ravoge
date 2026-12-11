import assert from "node:assert/strict";
import test from "node:test";
import { analyzeTrainingIntent, generateIntelligentWorkout, planningProjection, retrieveGymKnowledge, validateTrainingAnalysis, type TrainingAnalysis } from "../../lib/workout-intelligence.ts";
import { generationSaveIssue, projectQualityContext, qualitySchemaFor, validateQualityWorkout } from "../../lib/workout-generation-quality.ts";
import { defaultProtocol } from "../../lib/workout-protocol.ts";
import { deidentifiedGenerationInput, generateAssistedWorkout } from "../../lib/workout-generation.ts";
import type { GenerationInput } from "../../lib/workout-generation.ts";
import { coachWorkoutHistory } from "../../lib/coach-workout-history.ts";

function context(goal="athletic_performance"):GenerationInput {
  const candidates=["squat","hinge","horizontal_pull","conditioning"].map((pattern,index)=>({id:`private-exercise-${index}`,name:"PRIVATE PERSON private@example.test",pattern,equipment:index===3?["rower"]:["dumbbells"],difficulty:"beginner",quality:"general_fitness",measurement:index===3?"time" as const:"reps" as const,laterality:"bilateral",repMax:20}));
  const references=["athletic_performance","muscle_gain","fat_loss"].map((goal,index)=>({id:`private-source-${index}`,title:"RAW SOURCE MUST NOT BE SENT",revision:1,goal,duration:40,exercises:candidates.map(e=>({libraryExerciseId:e.id,sets:3,reps:e.measurement==="reps"?8:1,restSeconds:90,protocol:defaultProtocol(e.measurement)}))}));
  return {schemaVersion:2,snapshot:"private-snapshot",intakeId:"private-intake",goal,secondaryGoal:"strength",trainingFocus:goal==="athletic_performance"?"running_5k":goal==="muscle_gain"?"muscle_growth":"fat_loss_support",experience:"intermediate",frequency:3,duration:45,targets:{weightKg:80},bodyComposition:{weightKg:90},restrictions:{tags:["impact"],hasInjuries:true,hasPain:false,hasLimitations:true,hasAvoidedExercises:true,coachReviewed:true},equipment:["dumbbells","rower"],candidates,references,knowledgeCatalog:references,knowledgeCounts:{total:124,approved:3,eligible:3},history:[],facilities:[{type:"turf",length:25,unit:"yards"}]};
}
function analysis(goal="athletic_performance"):TrainingAnalysis {
  return {objectives:goal==="athletic_performance"?["running_economy","aerobic_endurance"]:goal==="muscle_gain"?["hypertrophy"]:["general_fitness","fat_loss_support"],priorityPatterns:goal==="athletic_performance"?["conditioning","hinge","squat"]:["squat","hinge","horizontal_pull"],methods:["warmup","strength","conditioning"],preferredFormats:["straight"],progression:"technique_then_reps",intensityCeiling:7};
}
function output(input:GenerationInput) {
  const rows=input.goal==="muscle_gain"?[0,1,2]:[0,1,2,3];
  return {title:"Individual Coach-review session",rationale:"Adapted reviewed gym structures to the saved goal, restrictions and actual resources.",durationMinutes:40,sourceReferenceKeys:["reference_1"],exercises:rows.map(index=>({exerciseKey:`exercise_${index+1}`,sets:3,reps:index===3?1:input.goal==="muscle_gain"?12:input.goal==="athletic_performance"?6:10,restSeconds:input.goal==="athletic_performance"?120:90,notes:"Coach confirms technique and load.",reason:"Compatible movement adapted to the Client goal and reviewed gym structure.",protocol:{...defaultProtocol(index===3?"time":"reps"),block:index===3?"conditioning":"strength"}}))};
}

test("coach generation without loaded gym workouts never calls AI for a generic replacement", async () => {
  const input = { schemaVersion: 2, references: [], requireGymProgramming: true } as unknown as GenerationInput;
  const sdk = { responses: { create: () => assert.fail("Coach generation must use the gym library") } };
  const result = await generateIntelligentWorkout(input, sdk as never);
  assert.equal(result.workout, null);
  assert.match("blocker" in result ? result.blocker ?? "" : "", /loaded gym workout/);
});

test("routine generation validates a provider draft without live research and uses saved coach edits in both model requests", async t => {
  t.mock.method(Date, "now", () => Date.parse("2026-12-07T22:00:00Z"));
  const input = context("fat_loss");
  input.restrictions = { tags: [], hasInjuries: false, hasPain: false, hasLimitations: false, hasAvoidedExercises: false, coachReviewed: true };
  input.intakeContext = { version: 2, age: 35, currentWeightLb: null, recentWorkoutDays: 2, success: "", targetDate: null, outsideActivity: "", outsideFrequency: "", sleepHours: 7, barriers: [], goalTarget: "", noInjuryReport: true };
  const reference = input.references[2];
  reference.segments = [{ key: "row_1", exerciseIds: input.candidates.map(c => c.id) }];
  input.references = [reference];
  input.knowledgeCatalog = [reference];
  input.requireGymProgramming = true;
  const prior = reference.exercises.slice(0, 3);
  input.coachWorkoutHistory = coachWorkoutHistory([{ status: "draft", original_recommendation: prior, final_prescription: prior,
    coach_draft: { exercises: [{ ...prior[0], reps: 11 }, prior[1], reference.exercises[3]], instructions: "PRIVATE COACH NOTES" } }]);
  const responses: Record<string, unknown>[] = [];
  const sdk = { responses: { create: async (request: { input: { content: string }[]; tools: unknown[] }) => {
    assert.deepEqual(request.tools, []);
    const projected = JSON.parse(request.input[0].content);
    responses.push(projected);
    assert.doesNotMatch(JSON.stringify(projected.coachEdits), /PRIVATE COACH NOTES|private-exercise/);
    assert.equal(projected.coachEdits[0].changes.find((change: { action: string }) => change.action === "adjusted").dose.reps, 11);
    if (responses.length === 1) return { status: "completed", output_text: JSON.stringify(analysis("fat_loss")) };
    assert.equal(projected.coachEdits[0].changes.find((change: { action: string }) => change.action === "added").exerciseKey, "exercise_4");
    const draft = output(input);
    draft.exercises[0].reps = 11;
    draft.exercises.splice(2, 1);
    return { status: "completed", output_text: JSON.stringify({ ...draft,
      coachReview: { goalSupport: "Develop consistent training.", weeklyPlan: [1,2,3].map(day => ({ day, focus: "Moderate training and recovery" })), injuryAdaptations: [], progression: "Progress after successful work.", regression: "Reduce volume when recovery falls.", unresolvedQuestions: [] },
      exercises: draft.exercises.map(row => ({ ...row, provenance: { referenceKey: "reference_1", segmentKey: "row_1", adaptation: "Adapted for the client’s recent training", substitutionReason: "", evidenceIds: [] } })),
    }) };
  } } };
  const result = await generateIntelligentWorkout(input, sdk as never);
  assert.equal(responses.length, 2);
  assert.equal("evidence" in result ? result.evidence?.mode : undefined, "reviewed_cache");
  assert.equal(result.workout?.provenanceAudit?.gymPercentage, 100);
  assert.deepEqual(result.workout?.exercises.map(row => row.libraryExerciseId), [input.candidates[0].id, input.candidates[1].id, input.candidates[3].id]);
});

test("a pain check-in requires applicable guidance and never silently uses the reviewed general source", async t => {
  t.mock.method(Date, "now", () => Date.parse("2026-12-07T22:00:00Z"));
  const input = context("fat_loss");
  input.intakeContext = { version: 2, age: 35, currentWeightLb: null, recentWorkoutDays: 2, success: "", targetDate: null, outsideActivity: "", outsideFrequency: "", sleepHours: 7, barriers: [], goalTarget: "", noInjuryReport: true };
  input.todayReadiness = { answers: [4, 4, 2, 4, 4], hasPain: true, coachDecision: "accepted" };
  let calls = 0;
  const sdk = { responses: { create: async (request: { tools: { type: string }[] }) => {
    calls++;
    assert.equal(request.tools[0].type, "web_search");
    throw new Error("Synthetic guidance outage");
  } } };
  const result = await generateIntelligentWorkout(input, sdk as never);
  assert.equal(calls, 1);
  assert.equal(result.workout, null);
  assert.match("blocker" in result ? result.blocker ?? "" : "", /guidance for this intake is temporarily unavailable/);
});

test("the same fat-loss goal retains age and recovery differences in AI planning and cache identity", async () => {
  const older = context("fat_loss");
  older.age = 65;
  older.intakeAssessment = { movementObservations: {}, strengthAssessments: {}, recovery: { sleepQuality: 2, stress: 5, recovery: 2, sorenessFatigue: 4 }, preferences: [], dislikes: [] };
  const younger = { ...older, age: 26, intakeAssessment: { ...older.intakeAssessment, recovery: { sleepQuality: 5, stress: 1, recovery: 5, sorenessFatigue: 1 } } };
  const requests: Record<string, unknown>[] = [];
  const sdk = { responses: { create: async (request: { input: { content: string }[] }) => {
    requests.push(JSON.parse(request.input[0].content));
    return { status: "completed", output_text: JSON.stringify(analysis("fat_loss")) };
  } } };
  await analyzeTrainingIntent(older, sdk as never);
  await analyzeTrainingIntent(younger, sdk as never);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].age, 65);
  assert.equal(requests[1].age, 26);
  const recovery = requests[0].intakeRecovery as { ratings: Record<string, number>; scaleMeaning: Record<string, string> };
  assert.equal(recovery.ratings.stress, 5);
  assert.equal(recovery.scaleMeaning.stress, "1 low, 5 high");
  assert.equal(recovery.scaleMeaning.sleepQuality, "1 poor, 5 excellent");
  const generationContext = deidentifiedGenerationInput(older);
  assert.deepEqual(generationContext.intakeRecovery, requests[0].intakeRecovery);
  assert.ok(generationContext.rules.some(rule => rule.includes("working volume")));
});

test("runner, muscle-growth and fitness/fat-loss use a compact OpenAI intent then relevant gym retrieval and individualized validated drafts",async()=>{
  const signatures=new Set<string>();
  for(const goal of ["athletic_performance","muscle_gain","fat_loss"]) {
    const input=context(goal);let calls=0;
    const sdk={responses:{create:async(request:Record<string,unknown>)=>{
      calls++; const serialized=JSON.stringify(request); for(const secret of ["private@example.test","PRIVATE PERSON","private-source","private-exercise","RAW SOURCE","private-intake"]) assert.ok(!serialized.includes(secret));
      assert.equal(request.store,false);assert.deepEqual(request.tools,[]);
      if(calls===1) {assert.ok(!serialized.includes("publishedStructures"));assert.ok(serialized.includes(input.trainingFocus!));return {status:"completed",output_text:JSON.stringify(analysis(goal))};}
      assert.ok(serialized.includes("trainingAnalysis"));assert.ok(serialized.includes("reference_1"));assert.ok(!serialized.includes("knowledgeCatalog"));
      return {status:"completed",output_text:JSON.stringify(output(input))};
    }}};
    const result=await generateIntelligentWorkout(input,sdk as never);
    assert.equal(calls,2);assert.equal(result.intelligence?.method,"openai");assert.ok(result.workout);
    assert.equal(result.workout.sourceReviewIds?.[0],input.references.find(r=>r.goal===goal)!.id);
    assert.ok(result.workout.exercises.every(e=>e.load===null&&e.loadUnit==="lb"));signatures.add(JSON.stringify(result.workout.exercises.map(e=>[e.libraryExerciseId,e.reps,e.restSeconds])));
  }
  assert.equal(signatures.size,3);
});

test("retrieval searches all 124 reviewed entries instead of a newest-three prefix and respects gym identity",()=>{
  const input=context();const generic=input.references[2];
  input.knowledgeCatalog=Array.from({length:124},(_,i)=>({...generic,id:`review-${String(i).padStart(3,"0")}`,goal:i===123?"athletic_performance":"general_fitness"}));
  assert.equal(retrieveGymKnowledge(input,analysis())[0].id,"review-123");assert.equal(retrieveGymKnowledge(input,analysis()).length,1);
  const another=context();another.knowledgeCatalog=[{...another.references[0],id:"different-gym-immutable-review",exercises:another.references[0].exercises.slice(1)}];
  assert.notDeepEqual(retrieveGymKnowledge(input,analysis()),retrieveGymKnowledge(another,analysis()));
});

test("ranked gym references fit the session budget without excluding a longer best match from adaptation",()=>{
  const input=context();
  input.knowledgeCatalog=input.references.map((reference,i)=>({...reference,duration:[23,11,18][i]}));
  const selected=retrieveGymKnowledge(input,analysis());
  assert.ok(selected.length>0 && selected.length<=3);
  assert.ok(selected.reduce((minutes,r)=>minutes+r.duration,0)<=input.duration);
  input.knowledgeCatalog=[{...input.references[0],duration:90}];
  assert.equal(retrieveGymKnowledge(input,analysis())[0].duration,90);
});

test("analysis cache is bounded to validated deidentified context and invalidates on changed goals/history",async()=>{
  const input=context();input.duration=37;let calls=0;
  const sdk={responses:{create:async()=>{calls++;return {status:"completed",output_text:JSON.stringify(analysis())};}}};
  const a=await analyzeTrainingIntent(input,sdk as never),b=await analyzeTrainingIntent(input,sdk as never);
  assert.equal(a.cacheHit,false);assert.equal(b.cacheHit,true);assert.equal(calls,1);
  input.history=[{status:"completed",exercises:[{id:input.candidates[0].id,sets:3,reps:8,restSeconds:90,performance:{recorded:3,problematic:1,averageReps:5,averageLoad:20,averageRpe:8,averageWorkSeconds:null,averageDistance:null}}]}];
  await analyzeTrainingIntent(input,sdk as never);assert.equal(calls,2);
  const p=JSON.stringify(planningProjection(input));assert.ok(!p.includes("PRIVATE PERSON"));assert.ok(!p.includes("RAW SOURCE"));assert.ok(p.includes("averageLoadLb"));
});

test("retrieval excludes a whole incompatible circuit while preserving independent compatible blocks",()=>{
  const input=context(); const reference=input.references[0];
  const grouped={...defaultProtocol("reps"),format:"circuit" as const,group:"A"};
  reference.exercises=[{...reference.exercises[0],protocol:grouped},{...reference.exercises[1],libraryExerciseId:"unavailable",protocol:grouped},reference.exercises[2]];
  input.knowledgeCatalog=[reference];
  assert.deepEqual(retrieveGymKnowledge(input,analysis())[0].exercises,[reference.exercises[2]]);
});

test("unsafe/unknown analysis is rejected and a provider failure is a truthful structured-goal fallback",async()=>{
  const input=context();input.duration=38;
  for(const bad of [{...analysis(),priorityPatterns:["invented"]},{...analysis(),intensityCeiling:10},{...analysis(),progression:"prescribe_maximal_load"},{...analysis(),objectives:["diagnose_injury"]}]) assert.throws(()=>validateTrainingAnalysis(bad,input));
  let calls=0;const sdk={responses:{create:async()=>{calls++;throw Error("private provider failure");}}};
  assert.equal((await analyzeTrainingIntent(input,sdk as never)).method,"rules_fallback");assert.equal(calls,1);
});

test("no approved sources yields explicit general programming without fabricated historical source credits",()=>{
  const input=context();input.knowledgeCatalog=[];input.references=[];input.intelligence={analysis:analysis(),method:"openai",cacheHit:false};
  assert.deepEqual(retrieveGymKnowledge(input,analysis()),[]);
  const proposed=output(input);proposed.sourceReferenceKeys=[];
  assert.deepEqual(validateQualityWorkout(JSON.stringify(proposed),input).sourceReviewIds,[]);
  proposed.sourceReferenceKeys=["reference_1"];assert.throws(()=>validateQualityWorkout(JSON.stringify(proposed),input));
});

test("source claims and planned intensity cannot bypass existing review validation",()=>{
  const input=context();input.intelligence={analysis:analysis(),method:"openai",cacheHit:false};
  const missing=output(input);missing.sourceReferenceKeys=[];assert.throws(()=>validateQualityWorkout(JSON.stringify(missing),input));
  const forged=output(input);forged.sourceReferenceKeys=["foreign-source"];assert.throws(()=>validateQualityWorkout(JSON.stringify(forged),input));
  const intense=output(input);intense.exercises[0].protocol.targetRpe=8;assert.throws(()=>validateQualityWorkout(JSON.stringify(intense),input));
  assert.equal(generationSaveIssue("Invalid training analysis"),"Invalid training analysis");
  assert.equal(generationSaveIssue("private@example.test invalid raw workout"),"other_database_validation");
});

test("provider schema enforces the same planned intensity and beginner limits as validation; source group aliases cannot collide",()=>{
  const input=context();input.experience="beginner";input.intelligence={analysis:{...analysis(),intensityCeiling:6},method:"openai",cacheHit:false};
  const schema=qualitySchemaFor(input);
  assert.equal(schema.properties.exercises.items.properties.protocol.properties.targetRpe.maximum,6);
  assert.equal(schema.properties.exercises.items.properties.sets.maximum,3);
  input.references.forEach(r=>r.exercises.forEach(e=>{e.protocol={...e.protocol!,group:"PRIVATE SOURCE GROUP",format:"circuit"};}));
  const structures=projectQualityContext(input).publishedStructures;
  assert.notEqual(structures[0].sequence[0].protocol!.group,structures[1].sequence[0].protocol!.group);
  assert.ok(!JSON.stringify(structures).includes("PRIVATE SOURCE GROUP"));
});

test("empty or malformed provider JSON gets only one fixed-hint repair, never discarded safety checks or raw-output feedback",async()=>{
  const input=context();input.intelligence={analysis:analysis(),method:"openai",cacheHit:false};
  for(const invalid of ["","private@example.test malformed JSON"]) {
    let calls=0;
    const sdk={responses:{create:async(request:Record<string,unknown>)=>{
      calls++;
      if(calls===1) return {status:"completed",output_text:invalid};
      assert.ok(!JSON.stringify(request).includes("private@example.test"));
      assert.ok(JSON.stringify(request).includes(invalid?"response_json":"response_incomplete"));
      return {status:"completed",output_text:JSON.stringify(output(input))};
    }}};
    assert.ok((await generateAssistedWorkout(input,sdk as never)).workout);assert.equal(calls,2);
  }
});

test("one duration repair receives verified aggregate timing, never rejected draft prose",async()=>{
  const input=context();input.intelligence={analysis:analysis(),method:"openai",cacheHit:false};let calls=0;
  const short=output(input);short.title="DO NOT FORWARD REJECTED PROSE";short.exercises.forEach(e=>{e.sets=1;e.restSeconds=0;});
  const sdk={responses:{create:async(request:Record<string,unknown>)=>{
    calls++;if(calls===1)return {status:"completed",output_text:JSON.stringify(short)};
    const serialized=JSON.stringify(request);assert.ok(!serialized.includes(short.title));
    const projected=JSON.parse((request.input as {content:string}[])[0].content);
    assert.equal(projected.repair.issue,"duration");assert.ok(projected.repair.computation.timing.estimatedSeconds<900);
    assert.equal(projected.repair.computation.timing.minimumSeconds,900);assert.equal(projected.repair.computation.timing.maximumSeconds,2880);
    return {status:"completed",output_text:JSON.stringify(output(input))};
  }}};
  assert.ok((await generateAssistedWorkout(input,sdk as never)).workout);assert.equal(calls,2);
});

test("a scheduled 45- or 60-minute workout is validated by its work and rest", async () => {
  for (const duration of [45, 60]) {
    const input = { ...context(), duration, scheduledDurationMinutes: duration,
      intelligence: { analysis: analysis(), method: "openai" as const, cacheHit: false } };
    const timed = output(input);
    timed.durationMinutes = duration;
    timed.exercises.slice(0, 3).forEach(row => { row.restSeconds = 150; });
    timed.exercises[3].protocol.workSeconds = duration === 45 ? 218 : 518;
    const short = { ...output(input), durationMinutes: duration };
    let calls = 0;
    const sdk = { responses: { create: async (request: { input: { content: string }[] }) => {
      const projected = JSON.parse(request.input[0].content);
      assert.equal(projected.requestedDurationMinutes, duration);
      assert.deepEqual(projected.timingBudget, {
        requestedSeconds: duration * 60, minimumEstimatedSeconds: duration * 60 - 59, maximumEstimatedSeconds: duration * 60,
      });
      if (++calls === 1) return { status: "completed", output_text: JSON.stringify(short) };
      assert.equal(projected.repair.issue, "duration");
      return { status: "completed", output_text: JSON.stringify(timed) };
    } } };
    const result = await generateAssistedWorkout(input, sdk as never);
    assert.equal(calls, 2);
    assert.equal(result.workout?.durationMinutes, duration);
    timed.exercises[3].protocol.workSeconds++;
    assert.throws(() => validateQualityWorkout(JSON.stringify(timed), input), /invalid_output/);
  }
});

test("unchanged executable draft is repaired once; changing only title does not bypass it",async()=>{
  const input=context("muscle_gain");
  input.intelligence={analysis:analysis("muscle_gain"),method:"openai",cacheHit:false};
  const prior=validateQualityWorkout(JSON.stringify(output(input)),input);
  input.recentDrafts=[{exercises:prior.exercises}];
  let calls=0;
  const sdk={responses:{create:async(request:{input:{content:string}[]})=>{
    calls++;
    const next=output(input);next.title="Another title";
    if(calls===2){assert.equal(JSON.parse(request.input[0].content).repair.issue,"repeated_session");next.exercises[0].reps=13;}
    return {status:"completed",output_text:JSON.stringify(next)};
  }}};
  const result=await generateAssistedWorkout(input,sdk as never);
  assert.ok(result.workout);assert.equal(calls,2);assert.equal(result.workout.exercises[0].reps,13);
});

test("saved phase drafts use the approved catalog to complete ten linked and individual rows", async t => {
  t.mock.method(Date, "now", () => Date.parse("2026-12-10T18:00:00Z"));
  const { buildClientTrainingProgram, programSession } = await import("../../lib/client-training-program.ts");
  const input = context("muscle_gain");
  const plan = buildClientTrainingProgram({
    startsOn: "2026-11-09", goal: "muscle_gain", sessionsPerWeek: 3, sessionMinutes: 45,
    preferredDays: [], experience: "intermediate", recentWorkoutDays: 3, recovery: 4, soreness: 2,
    sleepQuality: 4, stress: 2,
  });
  input.programSession = programSession(plan, "2026-12-10");
  input.generatedExerciseCount = 10;
  input.restrictions = { tags: [], hasInjuries: false, hasPain: false, hasLimitations: false, hasAvoidedExercises: false, coachReviewed: true };
  input.intakeContext = { version: 2, age: 35, currentWeightLb: null, recentWorkoutDays: 3, success: "", targetDate: null, outsideActivity: "", outsideFrequency: "", sleepHours: null, barriers: [], goalTarget: "", noInjuryReport: true };
  input.requireGymProgramming = true;
  const base = input.candidates[0];
  input.candidates = Array.from({ length: 10 }, (_, index) => ({
    ...base, id: `approved-${index}`, pattern: ["squat", "hinge", "horizontal_pull"][index % 3], loadRuleSupported: true,
    purposes: index === 1 || index === 4 ? ["mobility"] : index > 4 ? ["accessory"] : ["strength"],
  }));
  const reference = input.references[1];
  reference.exercises = [];
  reference.segments = [{ key: "workout_1", exerciseIds: [input.candidates[3].id] }];
  reference.sourceKind = "raw_reference";
  reference.rawStyle = { exerciseIds: [input.candidates[3].id], formats: [], terms: [], rawProtocolsUnverified: true };
  input.knowledgeCatalog = [reference];
  input.references = [reference];

  let calls = 0;
  const sdk = { responses: { create: async (request: { input: { content: string }[] }) => {
    const projected = JSON.parse(request.input[0].content);
    assert.equal(projected.programSession.phase, 2);
    assert.equal(projected.programSession.week, 5);
    if (++calls === 1) return { status: "completed", output_text: JSON.stringify(analysis("muscle_gain")) };
    assert.equal(projected.exerciseCount, 10);
    assert.equal(projected.approvedExercises.length, 10);
    assert.deepEqual(projected.programExerciseBins.mobility, ["exercise_2", "exercise_5"]);
    assert.deepEqual(projected.programExerciseBins.strengthCandidates, ["exercise_1", "exercise_3", "exercise_4"]);
    assert.ok(projected.programExerciseBins.accessoryAndCore.includes("exercise_6"));
    if (calls === 3) assert.equal(projected.repair.issue, "program_structure");
    const blocks = ["warmup", "preparation", "strength", "strength", "strength", "accessory", "accessory", "accessory", "accessory", "finisher"];
    return { status: "completed", output_text: JSON.stringify({
      title: "Phase two muscle growth", rationale: "Progresses the saved phase and starts with movement preparation.",
      durationMinutes: 35, sourceReferenceKeys: ["reference_1"],
      coachReview: {
        goalSupport: "Build repeatable strength and progress gradual training volume.",
        weeklyPlan: [1, 2, 3].map(day => ({ day, focus: "Alternate full-body movement emphases." })),
        injuryAdaptations: [], progression: "Advance after repeated good outcomes.",
        regression: "Hold targets when recovery is low.", unresolvedQuestions: [],
      },
      exercises: blocks.map((block, index) => {
        const paired = index === 3 || index === 4;
        return {
          exerciseKey: `exercise_${calls === 2 && index === 4 ? 6 : calls === 2 && index === 5 ? 5 : index + 1}`,
          sets: paired ? 3 : 2, reps: 8,
          restSeconds: index === 3 ? 0 : 60, notes: "", reason: "Chosen for the movement slot and saved weekly emphasis.",
          protocol: { ...defaultProtocol(), block, format: paired ? "superset" : "straight", group: paired ? "Block A pair" : "" },
          provenance: index === 3
            ? { referenceKey: "reference_1", segmentKey: "workout_1", adaptation: "Uses the saved main movement.", substitutionReason: "", evidenceIds: [] }
            : { referenceKey: null, segmentKey: null, adaptation: "Uses the approved catalog.", substitutionReason: "Fills a missing movement slot while matching the phase.", evidenceIds: ["evidence_1"] },
        };
      }),
    }) };
  } } };
  const result = await generateIntelligentWorkout(input, sdk as never);
  assert.equal(calls, 3);
  assert.equal(result.workout?.exercises.length, 10);
  assert.equal(result.workout?.exercises[3].protocol?.group, result.workout?.exercises[4].protocol?.group);
  assert.equal(result.workout?.provenanceAudit?.gymBouts, 3);
  assert.deepEqual(result.workout?.sourceReviewIds, [reference.id]);
});
