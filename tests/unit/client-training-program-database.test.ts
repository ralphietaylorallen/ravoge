import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

function migration(filename: string) {
  return readFileSync(new URL(`../../supabase/migrations/${filename}.sql`, import.meta.url), "utf8");
}

test("the intake RPC saves a plan and pending tests atomically, while rejecting partial conditioning results", async () => {
  const db = new PGlite();
  const actor = "10000000-0000-4000-8000-000000000001";
  const gym = "10000000-0000-4000-8000-000000000002";
  const client = "10000000-0000-4000-8000-000000000003";
  const scheduled = migration("20260922215649_scheduling_assignment_intake_v1");
  const repair = migration("20261018225529_three_device_intake_repair");
  const loads = migration("20261022191400_deterministic_starting_loads");
  const history = migration("20261023203912_intake_goals_injury_history");
  const section = (source: string, start: string, end?: string) =>
    source.slice(source.indexOf(start), end ? source.indexOf(end, source.indexOf(start)) : undefined);
  try {
    await db.exec(`
      create schema auth;
      create schema private;
      create role anon;
      create role authenticated;
      create table auth.users (id uuid primary key);
      create table public.organizations (id uuid primary key, timezone text, status text);
      create table public.profiles (id uuid primary key, account_status text);
      create table public.organization_memberships (
        organization_id uuid, user_id uuid, role text, status text, unique (organization_id, user_id)
      );
      create table public.client_intakes (
        id uuid primary key default gen_random_uuid(), organization_id uuid, client_user_id uuid,
        custom_fields jsonb, primary_goal text, unique (id, organization_id, client_user_id)
      );
      create table public.client_states (intake_id uuid, state_values jsonb);
      create table public.client_injury_spots (organization_id uuid, client_user_id uuid, removed_at timestamptz);
      create table public.organization_hours (organization_id uuid, is_closed boolean);
      create table public.generated_prescriptions (id uuid, organization_id uuid, client_user_id uuid, intake_id uuid,
        coach_user_id uuid, status text, generation_context jsonb);
      create table public.exercise_load_rules (exercise_id uuid, organization_id uuid, active boolean);
      create function public.get_pound_generation_input(uuid) returns jsonb language sql as $$
        select '{"intakeContext":{"version":2},"knowledgeCatalog":[]}'::jsonb
      $$;
      create function public.complete_pound_before_spots(uuid, text, jsonb, jsonb) returns void language sql as $$
        update public.generated_prescriptions set generation_context = '{"trainingSnapshot":{}}'::jsonb where id=$1
      $$;
      create function auth.uid() returns uuid language sql stable as $$ select '${actor}'::uuid $$;
      create function private.has_active_coach_client_assignment(uuid, uuid, uuid) returns boolean
        language sql stable as $$ select ($1, $2, $3) = ('${gym}'::uuid, '${actor}'::uuid, '${client}'::uuid) $$;
      create function public.upsert_client_intake(uuid, jsonb) returns uuid language sql as $$
        insert into public.client_intakes (organization_id, client_user_id, custom_fields)
        values ('${gym}', $1, $2->'customFields') returning id
      $$;
      insert into auth.users values ('${actor}');
      insert into public.profiles values ('${actor}', 'active');
      insert into public.organizations values ('${gym}', 'America/Denver', 'active');
      insert into public.organization_memberships values ('${gym}', '${actor}', 'coach', 'active');
    `);
    await db.exec(section(scheduled, "create table public.client_intake_baselines", "create index client_intake_baselines_client_idx"));
    await db.exec(section(repair, "create or replace function public.save_client_intake_v1"));
    await db.exec(section(loads, "alter table public.client_intake_baselines", "-- Exact confirmed sizes"));
    await db.exec(section(loads, "alter function public.save_client_intake_v1", "-- Legacy approval RPCs"));
    await db.exec(section(history, "alter function public.save_client_intake_v1", "-- Add canonical source segment"));
    const payload = { primaryGoal: "mobility", trainingFrequencyGoal: 2, customFields: {
      intakeContext: { version: 2, age: 35, recentWorkoutDays: 1 },
      trainingProgram: { version: 1, phases: [{ weeks: 4 }, { weeks: 4 }, { weeks: 4 }] },
    } };
    const baseline = { squatVariation: "back_squat", squatOneRmMethod: "not_tested", benchVariation: "Bench Press",
      benchOneRmMethod: "not_tested", pullupMode: "bodyweight", pullupStrictReps: null };
    const save = (measurements: typeof baseline, target = client) => db.query<{ id: string }>(
      "select public.save_client_intake_v1($1, $2, $3, '{\"status\":\"pending\"}'::jsonb) as id",
      [target, payload, measurements],
    );
    await assert.rejects(save(baseline), /pullup_strict_reps/);
    await db.exec(migration("20261211160954_client_training_programs"));
    await db.exec(migration("20261214063014_record_workout_generation_method"));
    await db.exec(migration("20261214165234_workout_context_and_request_reuse"));
    const result = await save(baseline);
    const persisted = await db.query(
      `select i.custom_fields->'trainingProgram' plan, b.pullup_strict_reps, b.rower_distance_m, b.inbody_status
       from public.client_intakes i join public.client_intake_baselines b on b.intake_id=i.id where i.id=$1`,
      [result.rows[0].id],
    );
    assert.deepEqual(persisted.rows, [{
      plan: payload.customFields.trainingProgram, pullup_strict_reps: null, rower_distance_m: null, inbody_status: "pending",
    }]);
    const partialBaseline = { ...baseline, rowerDistanceM: 500 };
    await assert.rejects(save(partialBaseline), /check constraint/);
    await assert.rejects(save(baseline, gym), /not assigned/);
    const { rows } = await db.query<{ count: number }>("select count(*)::int as count from public.client_intakes");
    assert.equal(rows[0].count, 1);
    const draftId = "10000000-0000-4000-8000-000000000004";
    const movements = Array.from({ length: 10 }, (_, i) => ({
      libraryExerciseId: `20000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      sets: 2, protocol: { block: i < 2 ? "warmup" : "strength" },
    }));
    await db.query("insert into public.generated_prescriptions values ($1,$2,$3,$4,$5,'draft','{}')",
      [draftId, gym, client, result.rows[0].id, actor]);
    await db.query("insert into public.exercise_load_rules select unnest($1::uuid[]), null, true",
      [movements.map(row => row.libraryExerciseId)]);
    const programSession = { phase: 1, week: 1, day: 1 };
    const details = {
      model: "fixture", programSession,
      provenanceAudit: { version: 1, rows: movements.map(row => ({
        exerciseId: row.libraryExerciseId, adaptation: "Adapted to the program.", substitutionReason: "Fills an approved movement slot.", evidenceIds: ["evidence_1"],
      })) },
      evidence: { version: "retrieved-v1", cacheHit: true, sources: [{
        id: "evidence_1", url: "https://www.cdc.gov/physical-activity-basics/guidelines/adults.html", title: "Reviewed guidance",
        retrievedAt: "2026-10-22", applicability: "Reviewed general training guidance.", recommendations: [], limitations: [],
      }] },
    };
    const finish = (exercises: typeof movements, metadata: Omit<typeof details, "programSession"> & { programSession?: typeof programSession }) =>
      db.query("select public.complete_pound_prescription($1, 'snapshot', $2, $3)", [draftId, { exercises }, metadata]);
    await assert.rejects(finish(movements.slice(0, 9), details), /ten distinct/);
    await assert.rejects(finish(movements, { ...details, programSession: undefined }), /90 percent/);
    await finish(movements, details);
    const completed = await db.query("select generation_context->'programSession' as session from public.generated_prescriptions where id=$1", [draftId]);
    assert.deepEqual(completed.rows, [{ session: programSession }]);

    await db.exec(migration("20261211161016_allow_recomposition_in_structured_intake"));
    const recomposition = { primaryGoal: "body_recomposition", trainingFrequencyGoal: 2, customFields: {
      ...payload.customFields, bodyCompositionGoals: { weightKg: 70, bodyFatPercentage: 25, skeletalMuscleMassKg: 30 },
    } };
    const savedRecomposition = await db.query<{ id: string }>(
      "select public.save_client_intake_v1($1, $2, $3, '{\"status\":\"pending\"}'::jsonb) as id", [client, recomposition, baseline]);
    const goals = await db.query("select custom_fields->'bodyCompositionGoals' as targets from public.client_intakes where id=$1",
      [savedRecomposition.rows[0].id]);
    assert.deepEqual(goals.rows, [{ targets: { bodyFatPercentage: 25, skeletalMuscleMassKg: 30 } }]);
  } finally {
    await db.close();
  }
});
