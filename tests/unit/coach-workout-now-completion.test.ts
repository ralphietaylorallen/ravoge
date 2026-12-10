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
      create type public.organization_role as enum('coach','client');
      create table public.organizations (id uuid primary key, timezone text);
      create table public.workout_assignments (
        id uuid primary key, organization_id uuid, coach_user_id uuid, client_user_id uuid, status text,
        scheduled_date date, execution_started_at timestamptz, completed_at timestamptz, client_difficulty integer,
        client_feedback text, execution_duration_minutes integer, execution_coach_notes text
      );
      create table public.workout_exercises (id integer primary key, workout_assignment_id uuid, prescription_details jsonb);
      create table public.workout_sets (
        id integer primary key, workout_exercise_id integer, completed_at timestamptz, client_result text, execution_result text, outcome_status text
      );
      create table public.workout_session_reports (
        workout_assignment_id uuid primary key, client_user_id uuid, workout_date date,
        score_snapshot jsonb, score_version text
      );
      create function private.has_active_role(uuid, public.organization_role[]) returns boolean language sql stable as $$
        select auth.uid() = '11111111-1111-4111-8111-111111111111'::uuid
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
    await db.exec("alter table public.workout_sets add column actual_reps integer, add column prescribed_reps integer default 8");
    await db.exec(await readFile(new URL("../../supabase/migrations/20261210040100_coach_completion_score_range.sql", import.meta.url), "utf8"));
    const org = "00000000-0000-4000-8000-000000000001", coach = "11111111-1111-4111-8111-111111111111";
    const client = "00000000-0000-4000-8000-000000000003", workout = "00000000-0000-4000-8000-000000000004";
    const empty = "00000000-0000-4000-8000-000000000005", full = "00000000-0000-4000-8000-000000000006";
    await db.query("insert into organizations values ($1, 'America/Denver')", [org]);
    await db.query(
      "insert into workout_assignments (id, organization_id, coach_user_id, client_user_id, status, scheduled_date) select id, $1, $2, $3, 'assigned', '2030-01-01' from unnest($4::uuid[]) id",
      [org, coach, client, [workout, empty, full]],
    );
    await db.query(
      "insert into workout_exercises values (1,$1,'{\"block\":\"strength\"}'),(2,$1,'{\"block\":\"warmup\"}'),(3,$2,null),(4,$3,null)",
      [workout, empty, full],
    );
    await db.exec(`insert into workout_sets (id, workout_exercise_id, completed_at, client_result, execution_result, outcome_status) values (1,1,now(),'complete','complete','completed'),
      (2,1,now(),'complete','complete','completed'),(3,1,null,null,null,null),
      (4,2,now(),'complete','complete','completed'),(5,3,null,null,null,null),
      (6,4,now(),null,'exceeded','completed')`);
    await db.exec("update workout_sets set actual_reps = 8 where id in (1,4,6)");
    await db.exec("update workout_sets set actual_reps = 4 where id = 2");
    async function finish(actor: string, id: string, difficulty: number | null = null) {
      await db.exec("set role authenticated");
      try {
        await db.query("select set_config('request.jwt.claim.sub', $1, false)", [actor]);
        await db.query("select public.finish_coach_workout_now($1,$2,null,null,null)", [id, difficulty]);
      } finally {
        await db.exec("reset role");
      }
    }
    await assert.rejects(finish(client, workout), /active assigned Coach/);
    await assert.rejects(finish(coach, workout, 6), /Invalid workout completion/);
    await finish(coach, workout);
    await finish(coach, workout);
    await finish(coach, empty);
    await finish(coach, full);

    const reports = await db.query<{ client_user_id: string; actual_day: boolean; score: { status: string; value: number | null; components: { completion: Record<string, number> } } }>(`
      select client_user_id, workout_date=(now() at time zone 'America/Denver')::date as actual_day, score_snapshot as score
      from workout_session_reports order by workout_assignment_id
    `);
    assert.equal(reports.rows.length, 3);
    assert.ok(reports.rows.every(row => row.client_user_id === client && row.actual_day));
    assert.deepEqual(reports.rows.map(row => [row.score.status, row.score.value]), [["scored", 80], ["scored", 72], ["scored", 96]]);
    assert.equal(reports.rows[0].score.components.completion.eligibleSets, 3);
    assert.equal(reports.rows[0].score.components.completion.recordedSets, 2);
    assert.equal((await db.query<{ completed_at: null | Date }>("select completed_at from workout_sets where id=3")).rows[0].completed_at, null);
    assert.equal((await db.query<{ allowed: boolean }>("select has_function_privilege('anon','public.finish_coach_workout_now(uuid, integer, text, integer, text)','execute') as allowed")).rows[0].allowed, false);
  } finally {
    await db.close();
  }
});
