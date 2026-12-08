import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("manual single and paired supersets save full rounds and revisions stay in private history", async () => {
  const db = new PGlite();
  const coach = "00000000-0000-4000-8000-000000000001";
  const client = "00000000-0000-4000-8000-000000000002";
  const partner = "00000000-0000-4000-8000-000000000003";
  const org = "00000000-0000-4000-8000-000000000004";
  try {
    await db.exec(`
      create schema auth;
      create schema private;
      create role anon;
      create role authenticated;
      create function auth.uid() returns uuid language sql as $$ select '${coach}'::uuid $$;
      create table organizations(id uuid, status text);
      create table profiles(id uuid, account_status text);
      create table private.request_memberships(organization_id uuid, user_id uuid, role text, status text);
      create function private.has_active_coach_client_assignment(uuid,uuid,uuid) returns boolean language sql as $$
        select $3 in ('${client}'::uuid,'${partner}'::uuid)
      $$;
      create function private.mark_workout_pounds(uuid) returns void language sql as $$ select $$;
      create table workout_assignments(id uuid primary key default gen_random_uuid(), organization_id uuid, coach_user_id uuid,
        client_user_id uuid, title text, instructions text, scheduled_date date, scheduled_time time,
        status text default 'assigned', paired_workout_group_id uuid);
      create table workout_exercises(workout_assignment_id uuid, exercise_name text, sets integer, reps integer, load numeric,
        load_unit text, rest_seconds smallint check (rest_seconds between 10 and 1800), notes text, selection_reason text, sort_order integer, prescription_details jsonb);
      create table generated_prescriptions(id uuid primary key default gen_random_uuid(), status text default 'draft',
        final_prescription jsonb, generation_context jsonb);
      insert into organizations values('${org}','active');
      insert into profiles values('${coach}','active');
      insert into private.request_memberships values('${org}','${coach}','coach','active');
    `);
    const migrations = await readdir("supabase/migrations");
    for (const suffix of ["_grouped_coach_workouts.sql", "_allow_zero_workout_rest.sql"]) {
      const migration = migrations.find(name => name.endsWith(suffix));
      assert.ok(migration);
      await db.transaction(async tx => {
        await tx.exec(await readFile(`supabase/migrations/${migration}`, "utf8"));
      });
    }
    const exercises = [
      { name: "Squat", sets: 3, reps: 8, mode: "reps", group: "1", restSeconds: 0 },
      { name: "Med Ball Slam", sets: 3, reps: 10, mode: "reps", group: "1", restSeconds: 0 },
      { name: "Push-up", sets: 3, reps: 1, mode: "time", durationSeconds: 25, group: "1", restSeconds: 60 },
    ];
    const plan = (rows: object[], time = "10:00") => db.query<{ id: string }>(
      "select public.create_planned_workout_assignment_lb($1,'Test session',null,'2027-01-01',$2,$3) id",
      [client, time, JSON.stringify(rows)],
    );
    const id = (await plan(exercises)).rows[0].id;
    const saved = await db.query(
      "select exercise_name,sets,reps,rest_seconds,prescription_details->>'format' as format,prescription_details->>'group' as frame,prescription_details->>'workSeconds' as seconds from workout_exercises where workout_assignment_id=$1 order by sort_order", [id],
    );
    assert.deepEqual(saved.rows, [
      { exercise_name: "Squat", sets: 3, reps: 8, rest_seconds: 0, format: "superset", frame: "1", seconds: null },
      { exercise_name: "Med Ball Slam", sets: 3, reps: 10, rest_seconds: 0, format: "superset", frame: "1", seconds: null },
      { exercise_name: "Push-up", sets: 3, reps: 1, rest_seconds: 60, format: "superset", frame: "1", seconds: "25" },
    ]);
    await assert.rejects(() => plan([exercises[0]], "10:30"), /consecutive exercises/);
    await assert.rejects(() => plan([{ ...exercises[0], restSeconds: 30 }, ...exercises.slice(1)], "10:30"), /rest belongs/);
    await assert.rejects(() => plan([exercises[0], { ...exercises[1], group: null }, exercises[2]], "10:30"), /consecutive exercises/);
    await plan([{ name: "Legacy squat", sets: 2, reps: 8 }], "10:30");
    await assert.rejects(() => db.query("update workout_exercises set rest_seconds=-1"), /rest_seconds_check/);
    const pair = (secondary: object[]) => db.query<{ ids: { secondaryWorkoutId: string } }>(
      "select public.create_paired_planned_workout_assignments_lb($1,$2,'Paired test',null,'2027-01-01','11:00',$3,$4) ids",
      [client, partner, JSON.stringify(exercises), JSON.stringify(secondary)],
    );
    await assert.rejects(() => pair(exercises.map(row => ({ ...row, group: null }))), /same exercise/);
    const secondary = (await pair(exercises.map(row => ({ ...row, sets: 2 })))).rows[0].ids.secondaryWorkoutId;
    assert.deepEqual((await db.query("select distinct sets from workout_exercises where workout_assignment_id=$1", [secondary])).rows, [{ sets: 2 }]);

    await db.exec(`
      insert into generated_prescriptions default values;
      update generated_prescriptions set generation_context='{"coachDraft":{"exercises":[{"reps":8}]}}';
      update generated_prescriptions set generation_context='{"coachDraft":{"exercises":[{"reps":6}]}}';
      update generated_prescriptions set status='assigned',final_prescription='[{"reps":6}]';
    `);
    const history = await db.query("select kind,snapshot from private.coach_workout_revision_log order by id");
    assert.deepEqual(history.rows, [
      { kind: "saved_draft", snapshot: { exercises: [{ reps: 8 }] } },
      { kind: "saved_draft", snapshot: { exercises: [{ reps: 6 }] } },
      { kind: "approved", snapshot: [{ reps: 6 }] },
    ]);
    assert.deepEqual((await db.query("select has_table_privilege('authenticated','private.coach_workout_revision_log','select') as permitted")).rows, [{ permitted: false }]);
  } finally {
    await db.close();
  }
});
