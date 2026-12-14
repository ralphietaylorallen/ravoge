import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { buildClientTrainingProgram, programSession } from "../../lib/client-training-program.ts";
import { isMobilityExercise, isProgramAnchor } from "../../lib/programming-library.ts";
import { matchTrainingWorkoutExamples, trainingWorkoutExamples } from "../../lib/training-workout-examples.ts";
import { workoutBlockLibrary } from "../../lib/workout-block-library.ts";
import { projectQualityContext } from "../../lib/workout-generation-quality.ts";
import { deidentifiedGenerationInput } from "../../lib/workout-generation.ts";
import { defaultProtocol, estimateWorkoutSeconds } from "../../lib/workout-protocol.ts";
import type { GenerationInput } from "../../lib/workout-generation.ts";
import { generateIntelligentWorkout } from "../../lib/workout-intelligence.ts";

function migration(filename: string) {
  return readFileSync(new URL(`../../supabase/migrations/${filename}.sql`, import.meta.url), "utf8");
}

function section(source: string, start: string, end: string) {
  const index = source.indexOf(start);
  return source.slice(index, source.indexOf(end, index));
}

test("every phase library example uses ten distinct catalog exercises and respects current compatibility", async t => {
  const db = new PGlite();
  const base = migration("20260920233000_gate4_intake_prescription_v0");
  const quality = migration("20261019051718_workout_quality_foundation");
  const loading = migration("20261022191400_deterministic_starting_loads");
  const supplement = migration("20261211161004_expand_programming_exercise_library");

  try {
    await db.exec(`create schema auth; create table auth.users (id uuid primary key); create table public.organizations (id uuid primary key);`);
    await db.exec(section(base, "create table public.exercise_library", "create table public.generated_prescriptions"));
    await db.exec(section(base, "insert into public.exercise_library (", "alter table public.client_intakes enable"));
    await db.exec(section(quality, "alter table public.exercise_library\n", "create or replace function private.generation_exercise_compatible"));
    await db.exec(section(loading, "insert into public.exercise_library", "alter table public.exercise_load_rules enable"));
    await db.exec(section(loading, "insert into public.exercise_load_rules", "-- Immutable rule revisions"));
    await db.exec(supplement);
    await db.exec(supplement);
    const blockMigration = migration("20261211161009_expand_workout_block_exercises");
    await db.exec(blockMigration);
    await db.exec(blockMigration);

    type Exercise = GenerationInput["candidates"][number] & { contraindications: string[] };
    const { rows: exercises } = await db.query<Exercise>(`
      select e.id, e.name, e.name as "canonicalName", e.movement_pattern as pattern, e.purposes, e.primary_quality as quality,
        e.default_rep_max as "repMax", e.laterality, e.measurement, e.difficulty, e.equipment_requirements as equipment,
        e.contraindication_tags as contraindications, count(r.id) = 1 as "loadRuleSupported"
      from public.exercise_library e left join public.exercise_load_rules r on r.exercise_id=e.id and r.active
      where e.organization_id is null and e.is_active group by e.id
    `);
    const catalog = new Map(exercises.map(exercise => [exercise.name, exercise]));
    assert.equal(trainingWorkoutExamples.length, 288);
    assert.equal(new Set(trainingWorkoutExamples.map(example => example.id)).size, 288);
    assert.ok(new Set(trainingWorkoutExamples.map(example => example.movements.map(row => row.name).join("|"))).size >= 200);
    for (const example of trainingWorkoutExamples) {
      assert.equal(new Set(example.movements.map(row => row.name)).size, 10, example.id);
      assert.ok(example.movements.every(row => catalog.get(row.name)?.loadRuleSupported), example.id);
      assert.ok(isMobilityExercise(catalog.get(example.movements[3].name)), example.id);
      if (example.track !== "recovery") assert.ok(isProgramAnchor(catalog.get(example.movements[2].name)), example.id);
      if (example.setup === "bodyweight") assert.ok(example.movements.every(row => catalog.get(row.name)?.equipment.length === 0), example.id);
      if (example.powerPrimer) assert.ok(catalog.get(example.powerPrimer)?.equipment.includes("open_training_area"), example.id);
    }

    const plan = buildClientTrainingProgram({ startsOn: "2026-12-07", goal: "fat_loss", sessionsPerWeek: 1,
      sessionMinutes: 40, preferredDays: [], experience: "beginner", recentWorkoutDays: 1,
      recovery: 4, soreness: 1, sleepQuality: 4, stress: 1 });
    const session = programSession(plan, "2026-12-07");
    const candidates = exercises.filter(exercise => !exercise.equipment.length && exercise.difficulty === "beginner");
    const aliases = new Map(candidates.map((exercise, index) => [exercise.id, `exercise_${index + 1}`]));
    const input = { candidates, programSession: session, references: [] } as unknown as GenerationInput;
    const [example] = matchTrainingWorkoutExamples(input, aliases) ?? [];
    assert.equal(example?.setup, "bodyweight");
    assert.equal(example.movements.length, 10);
    assert.ok(example.movements.every(row => row.exerciseKey?.startsWith("exercise_")));
    const restricted = candidates.filter(exercise => !exercise.contraindications.includes("knee_flexion"));
    assert.deepEqual(matchTrainingWorkoutExamples({ ...input, candidates: restricted }, aliases), []);
    const lighter = matchTrainingWorkoutExamples({ ...input, programSession: { ...session,
      decision: { mode: "recover", reason: "Use a lighter session.", effortCeiling: 6 } } }, aliases);
    assert.equal(lighter?.[0]?.cooldown, true);
    assert.equal(lighter?.[0]?.movements.find(row => row.role === "anchor")?.exampleDose.sets, 1);

    const compatible = exercises.filter(exercise => exercise.difficulty !== "advanced");
    const reference = {
      id: "gym-reference", title: "Gym reference", revision: 1, goal: "fat_loss", duration: 45, exercises: [],
      sourceKind: "raw_reference" as const, sourceScope: "gym" as const,
      segments: [{ key: "strength", exerciseIds: [catalog.get("Box Squat")!.id, catalog.get("Goblet Squat")!.id] }],
      rawStyle: { exerciseIds: [catalog.get("Box Squat")!.id, catalog.get("Goblet Squat")!.id], formats: [], terms: [], rawProtocolsUnverified: true },
    };
    const screened: GenerationInput = {
      snapshot: "snapshot", intakeId: "test-intake", schemaVersion: 2, goal: "fat_loss", secondaryGoal: null,
      experience: "intermediate", frequency: 1, duration: 45, equipment: [...new Set(compatible.flatMap(exercise => exercise.equipment))],
      age: 35, targets: {}, bodyComposition: {}, candidates: compatible, references: [], knowledgeCatalog: [reference], history: [],
      restrictions: { tags: [], hasInjuries: false, hasPain: false, hasLimitations: false, hasAvoidedExercises: false, coachReviewed: true },
      generatedExerciseCount: 10, requireGymProgramming: true,
      intakeContext: { version: 2, age: 35, currentWeightLb: null, recentWorkoutDays: 1, success: "", targetDate: null,
        outsideActivity: "", outsideFrequency: "", sleepHours: 7, barriers: [], goalTarget: "", noInjuryReport: true },
    };
    const unavailableProvider = { responses: { create: async () => { throw new Error("Synthetic model outage"); } } };
    const earlierDrafts: NonNullable<GenerationInput["recentDrafts"]> = [];
    for (const [duration, recovery] of [[45, false], [60, false], [60, false], [60, true]] as const) {
      const scheduled = programSession({ ...plan, sessionMinutes: duration }, "2026-12-07");
      const draft = await generateIntelligentWorkout({ ...screened, duration, scheduledDurationMinutes: duration,
        recentDrafts: earlierDrafts, draftVariationSeed: String(earlierDrafts.length),
        programSession: recovery ? { ...scheduled, decision: { mode: "recover", reason: "Logged recovery is low.", effortCeiling: 6 } } : scheduled,
      }, unavailableProvider as never);
      assert.equal(draft.method, "deterministic_program_v1");
      assert.ok(draft.workout);
      assert.equal(draft.workout.exercises.length, 10);
      assert.equal(draft.workout.durationMinutes, duration);
      assert.equal(estimateWorkoutSeconds(draft.workout.exercises), duration * 60);
      if (recovery) {
        assert.equal(draft.workout.exercises.at(-1)?.protocol?.block, "cooldown");
        assert.ok(draft.workout.exercises.filter(row => row.protocol?.block === "accessory").every(row => row.sets === 1));
      }
      assert.ok(draft.workout.provenanceAudit?.rows.some(row => row.referenceId === reference.id));
      assert.ok(earlierDrafts.every(prior => JSON.stringify(prior.exercises.map(row => row.libraryExerciseId).sort())
        !== JSON.stringify(draft.workout!.exercises.map(row => row.libraryExerciseId).sort())));
      earlierDrafts.unshift({ exercises: draft.workout.exercises });
    }
    const unreviewed = await generateIntelligentWorkout({ ...screened, programSession: session,
      restrictions: { ...screened.restrictions, coachReviewed: false },
    }, unavailableProvider as never);
    assert.equal(unreviewed.workout, null);

    await t.test("Workout Now falls back to a valid draft for a reviewed intake saved before version 2", async () => {
      const duration = 60;
      const legacy: GenerationInput = { ...screened, intakeContext: undefined, experience: "beginner", duration,
        candidates: compatible.filter(exercise => exercise.difficulty === "beginner"),
        programSession: programSession({ ...plan, sessionMinutes: duration }, "2026-12-07"),
      };
      const invalidProvider = { responses: { create: async () => ({ status: "completed", output_text: "{}" }) } };
      const draft = await generateIntelligentWorkout(legacy, invalidProvider as never);
      assert.equal(draft.method, "deterministic_program_v1");
      assert.equal(draft.providerIssue, "invalid_output");
      assert.ok(draft.workout);
      assert.equal(new Set(draft.workout.exercises.map(row => row.libraryExerciseId)).size, 10);
      assert.equal(draft.workout.provenanceAudit, undefined);
      assert.equal(draft.workout.durationMinutes, duration);
      assert.ok(draft.workout.exercises.every(row => legacy.candidates.some(exercise => exercise.id === row.libraryExerciseId)));

      const restricted = await generateIntelligentWorkout({ ...legacy,
        restrictions: { ...legacy.restrictions, hasPain: true },
      }, invalidProvider as never);
      assert.equal(restricted.workout, null);
    });

    for (const [bucket, blocks] of Object.entries(workoutBlockLibrary)) {
      assert.equal(blocks.length, 250, bucket);
      assert.equal(new Set(blocks.map(block => [...block.movements].sort().join("|"))).size, 250, bucket);
      for (const block of blocks) {
        assert.equal(new Set(block.movements).size, 3);
        assert.ok(block.movements.every(name => catalog.get(name)?.loadRuleSupported), block.movements.join(", "));
        if (bucket === "mobility") assert.ok(isMobilityExercise(catalog.get(block.movements[2])));
        if (bucket === "strength") assert.ok(isProgramAnchor(catalog.get(block.movements[0])));
      }
    }

    const focusOptions = ["Full body · squat emphasis", "Full body · hinge emphasis", "Upper body · push and pull",
      "Lower body · squat and hinge", "Unilateral work and trunk stability"] as const;
    for (const emphasis of focusOptions) {
      const exerciseRefs = (block: NonNullable<ReturnType<typeof projectQualityContext>["programBlockOptions"]>[number]) => [
        ...block.mobility.warmup, block.mobility.strengthPrimer, ...Object.values(block.strength), ...block.accessory, block.finisher.exerciseKey,
      ];
      const current = { ...input, history: [], programSession: { ...session, emphasis } };
      const projected = projectQualityContext(current);
      assert.ok(projected.programBlockOptions?.length, emphasis);
      const keys = exerciseRefs(projected.programBlockOptions[0]);
      assert.equal(new Set(keys).size, 10, emphasis);
      assert.ok(keys.every(key => key.startsWith("exercise_")));
      assert.equal(projected.programExamples, undefined);
      const next = projectQualityContext({ ...current, recentDrafts: [{ exercises: keys.map(key => ({
        libraryExerciseId: candidates[Number(key.slice(9)) - 1].id, sets: 2, reps: 8,
      })) }] });
      assert.ok(next.programBlockOptions?.length, emphasis);
      assert.ok(next.programBlockOptions.every(block => exerciseRefs(block).some(key => !keys.includes(key))), emphasis);
    }

    const restrictedProjection = projectQualityContext({ ...input, candidates: restricted, history: [] });
    assert.deepEqual(restrictedProjection.programBlockOptions, []);

    const fullGym = { ...input, candidates: exercises, history: [], targets: {}, bodyComposition: {}, goal: "fat_loss", experience: "beginner",
      frequency: 1, duration: 40, restrictions: { tags: [], hasInjuries: false, hasPain: false, hasLimitations: false, hasAvoidedExercises: false, coachReviewed: true },
      equipment: [...new Set(exercises.flatMap(row => row.equipment))],
      programSession: { ...session, emphasis: "Full body · squat emphasis" as const },
      intakeId: "private-fixture-intake", draftVariationSeed: "private-fixture-draft" };
    const choices = projectQualityContext(fullGym).programBlockOptions!;
    assert.equal(choices.length, 2);
    assert.deepEqual(projectQualityContext(fullGym).programBlockOptions, choices);
    assert.notDeepEqual(choices[0].mobility.warmup, choices[1].mobility.warmup);
    assert.notEqual(choices[0].finisher.exerciseKey, choices[1].finisher.exerciseKey);
    assert.doesNotMatch(JSON.stringify(deidentifiedGenerationInput(fullGym)), /private-fixture-(?:intake|draft)/);

    const starters = Array.from({ length: 20 }, (_, i) => projectQualityContext({ ...fullGym,
      draftVariationSeed: `fixture-${i}` }).programBlockOptions![0]);
    assert.ok(new Set(starters.map(option => option.mobility.warmup.join("|"))).size >= 5);
    assert.ok(new Set(starters.map(option => option.finisher.exerciseKey)).size >= 3);
    const previous = [
      ...choices[0].mobility.warmup.map(key => ({ key, block: "warmup" as const })),
      { key: choices[0].finisher.exerciseKey, block: "finisher" as const },
    ].map(({ key, block }) => ({ libraryExerciseId: exercises[Number(key.slice(9)) - 1].id,
      sets: 1, reps: 8, protocol: { ...defaultProtocol(), block } }));
    const [different] = projectQualityContext({ ...fullGym, recentDrafts: [{ exercises: previous }] }).programBlockOptions!;
    assert.notDeepEqual(different.mobility.warmup, choices[0].mobility.warmup);
    assert.notEqual(different.finisher.exerciseKey, choices[0].finisher.exerciseKey);
  } finally {
    await db.close();
  }
});
