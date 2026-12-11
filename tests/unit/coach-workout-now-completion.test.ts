import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("coach finish saves one report and an honest score even when sets are skipped", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create schema private;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      create type public.organization_role as enum('coach','client','owner');
      create type public.workout_status as enum('assigned','in_progress','completed','cancelled');
      create type public.set_outcome_status as enum('planned','completed','incomplete');
      create type public.set_failure_reason as enum('other','pain_discomfort');
      create table public.organizations (id uuid primary key, timezone text);
      create table public.workout_assignments (
        id uuid primary key, organization_id uuid, coach_user_id uuid, client_user_id uuid, status public.workout_status,
        scheduled_date date, execution_started_at timestamptz, completed_at timestamptz, client_difficulty integer,
        client_feedback text, execution_duration_minutes integer, execution_coach_notes text
      );
      create table public.workout_exercises (id uuid primary key, workout_assignment_id uuid, prescription_details jsonb, completed_at timestamptz);
      create table public.workout_sets (
        id uuid primary key default gen_random_uuid(), workout_exercise_id uuid, set_number integer not null,
        completed_at timestamptz, client_result text, execution_result text, outcome_status public.set_outcome_status default 'planned',
        actual_reps integer, prescribed_reps integer default 8, prescribed_load numeric, prescribed_load_unit text,
        actual_load numeric, actual_load_unit text, actual_work_seconds integer, actual_distance numeric, actual_rpe numeric,
        performed_library_exercise_id uuid, pain_reported boolean, failure_reason public.set_failure_reason,
        failure_notes text, difficulty text, recorded_by uuid, unique(workout_exercise_id,set_number)
      );
      create table public.workout_session_reports (
        workout_assignment_id uuid primary key, client_user_id uuid, workout_date date,
        score_snapshot jsonb, score_version text
      );
      create function private.has_active_role(uuid, public.organization_role[]) returns boolean language sql stable as $$
        select ('coach'=any($2) and auth.uid() = '11111111-1111-4111-8111-111111111111'::uuid)
          or ('client'=any($2) and auth.uid() = '00000000-0000-4000-8000-000000000003'::uuid)
      $$;
      create function private.can_manage_workout(uuid) returns boolean language sql stable as $$
        select exists (select 1 from public.workout_assignments where id = $1 and coach_user_id = auth.uid())
      $$;
      create function private.capture_session_report(uuid) returns void language sql as $$
        insert into public.workout_session_reports (workout_assignment_id, client_user_id, workout_date, score_snapshot)
        select id, client_user_id, scheduled_date, '{}'::jsonb
        from public.workout_assignments where id = $1 and status = 'completed' on conflict do nothing
      $$;
    `);
    await db.exec(await readFile(new URL("../../supabase/migrations/20261208072224_coach_workout_now_completion.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../../supabase/migrations/20261211160948_coach_completion_score_range.sql", import.meta.url), "utf8"));
    const player = await readFile(new URL("../../supabase/migrations/20261019052736_workout_player_readiness.sql", import.meta.url), "utf8");
    await db.exec(player.slice(player.indexOf("create function public.record_quality_workout_set"), player.indexOf("create table public.training_readiness_checkins")));
    await db.exec(await readFile(new URL("../../supabase/migrations/20261211161028_coach_workout_extra_sets.sql", import.meta.url), "utf8"));
    const org = "00000000-0000-4000-8000-000000000001", coach = "11111111-1111-4111-8111-111111111111";
    const client = "00000000-0000-4000-8000-000000000003", workout = "00000000-0000-4000-8000-000000000004";
    const empty = "00000000-0000-4000-8000-000000000005", full = "00000000-0000-4000-8000-000000000006";
    const selfTrain = "00000000-0000-4000-8000-000000000007";
    const ids = (prefix: string, n: number) => `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const exercise = (n: number) => ids("e", n), set = (n: number) => ids("a", n);
    await db.query("insert into organizations values ($1, 'America/Denver')", [org]);
    await db.query(
      "insert into workout_assignments (id, organization_id, coach_user_id, client_user_id, status, scheduled_date) select id, $1, $2, $3, 'assigned', '2030-01-01' from unnest($4::uuid[]) id",
      [org, coach, client, [workout, empty, full, selfTrain]],
    );
    await db.query(
      "insert into workout_exercises (id,workout_assignment_id,prescription_details) values ($1,$6,'{\"block\":\"strength\"}'),($2,$6,'{\"block\":\"warmup\"}'),($3,$7,null),($4,$8,null),($5,$9,null)",
      [exercise(1), exercise(2), exercise(3), exercise(4), exercise(5), workout, empty, full, selfTrain],
    );
    await db.query(`insert into workout_sets (id, workout_exercise_id, set_number, completed_at, client_result, execution_result, outcome_status, actual_reps) values
      ($1,$8,1,now(),'complete','complete','completed',8),($2,$8,2,now(),'complete','complete','completed',4),($3,$8,3,null,null,null,'planned',null),
      ($4,$9,1,now(),'complete','complete','completed',8),($5,$10,1,null,null,null,'planned',null),
      ($6,$11,1,now(),null,'exceeded','completed',8),($7,$12,1,now(),'complete','complete','completed',8)`,
      [...[1,2,3,4,5,6,7].map(set), ...[1,2,3,4,5].map(exercise)]);
    await db.query("update workout_sets set prescribed_load=35,prescribed_load_unit='lb',actual_rpe=7 where id=$1", [set(6)]);
    async function as<T>(actor: string, callback: () => Promise<T>) {
      await db.exec("set role authenticated");
      try {
        await db.query("select set_config('request.jwt.claim.sub', $1, false)", [actor]);
        return await callback();
      } finally {
        await db.exec("reset role");
      }
    }
    const finish = (actor: string, id: string, difficulty: number | null = null) => as(actor, () => db.query("select public.finish_coach_workout_now($1,$2,null,null,null)", [id, difficulty]));
    const add = (actor: string, id: string, movement: string, last: number) => as(actor, async () =>
      (await db.query<{ id: string }>("select public.add_coach_workout_set($1,$2,$3) id", [id, movement, last])).rows[0].id);
    await assert.rejects(add(coach, full, exercise(4), 1), /Start the workout/);
    await as(coach, () => db.query("select public.manage_quality_workout($1,'start',null,null)", [full]));
    await assert.rejects(add(client, full, exercise(4), 1), /active assigned Coach/);
    await assert.rejects(add(coach, full, exercise(1), 1), /Invalid workout exercise/);
    const extra = await add(coach, full, exercise(4), 1);
    assert.equal(await add(coach, full, exercise(4), 1), extra);
    assert.deepEqual((await db.query(`select set_number,prescribed_reps,prescribed_load::integer,prescribed_load_unit,coach_added,completed_at
      from workout_sets where id=$1`, [extra])).rows[0], {
      set_number: 2, prescribed_reps: 8, prescribed_load: 35, prescribed_load_unit: "lb", coach_added: true, completed_at: null,
    });
    const record = (actor: string, workoutId: string, setId: string, rpe: number) => as(actor, () => db.query(
      "select public.record_quality_workout_set($1,$2,'complete',$3)", [workoutId, setId, { reps: 8, rpe }]));
    await record(coach, full, set(6), 10);
    await record(coach, full, extra, 9);
    assert.deepEqual((await db.query("select actual_rpe::integer,completed_at is not null as recorded from workout_sets where id in ($1,$2) order by set_number", [set(6), extra])).rows,
      [{ actual_rpe: 7, recorded: true }, { actual_rpe: null, recorded: true }]);
    await add(coach, full, exercise(4), 2);
    await record(client, selfTrain, set(7), 6);
    assert.equal((await db.query<{ rpe: number }>("select actual_rpe::integer rpe from workout_sets where id=$1", [set(7)])).rows[0].rpe, 6);
    await add(coach, selfTrain, exercise(5), 1);
    await as(client, () => db.query("select public.manage_quality_workout($1,'finish',3,null)", [selfTrain]));
    await assert.rejects(finish(client, workout), /active assigned Coach/);
    await assert.rejects(finish(coach, workout, 6), /Invalid workout completion/);
    await finish(coach, workout);
    await finish(coach, workout);
    await finish(coach, empty);
    await finish(coach, full);
    await assert.rejects(add(coach, full, exercise(4), 3), /Start the workout/);

    const reports = await db.query<{ client_user_id: string; actual_day: boolean; score: { status: string; value: number | null; components: { completion: Record<string, number> } } }>(`
      select client_user_id, workout_date=(now() at time zone 'America/Denver')::date as actual_day, score_snapshot as score
      from workout_session_reports where workout_assignment_id<>$1 order by workout_assignment_id
    `, [selfTrain]);
    assert.equal(reports.rows.length, 3);
    assert.ok(reports.rows.every(row => row.client_user_id === client && row.actual_day));
    assert.deepEqual(reports.rows.map(row => [row.score.status, row.score.value]), [["scored", 80], ["scored", 72], ["scored", 96]]);
    assert.equal(reports.rows[0].score.components.completion.eligibleSets, 3);
    assert.equal(reports.rows[0].score.components.completion.recordedSets, 2);
    assert.equal((await db.query<{ completed_at: null | Date }>("select completed_at from workout_sets where id=$1", [set(3)])).rows[0].completed_at, null);
    assert.equal((await db.query<{ allowed: boolean }>("select has_function_privilege('anon','public.add_coach_workout_set(uuid, uuid, integer)','execute') as allowed")).rows[0].allowed, false);
    assert.equal((await db.query<{ allowed: boolean }>("select has_function_privilege('anon','public.finish_coach_workout_now(uuid, integer, text, integer, text)','execute') as allowed")).rows[0].allowed, false);
  } finally {
    await db.close();
  }
});
