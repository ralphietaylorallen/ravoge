import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("saved previews rotate through distinct exercise lists without changing on refresh", async () => {
  const db = new PGlite();
  const gym = "a1000000-0000-4000-8000-000000000001";
  const client = "a1000000-0000-4000-8000-000000000002";
  const otherClient = "a1000000-0000-4000-8000-000000000003";
  try {
    await db.exec(`
      create schema auth;
      create schema private;
      create role anon;
      create role authenticated;
      grant usage on schema private to authenticated;
      create type public.organization_role as enum ('coach');
      create type public.training_library_status as enum ('review','draft','published');
      create table public.organizations (id uuid primary key);
      create table public.profiles (id uuid primary key);
      create table public.client_intakes (id uuid, organization_id uuid, client_user_id uuid, version integer, primary_goal text);
      create table public.exercise_library (
        id uuid, name text, is_active boolean, organization_id uuid, equipment_requirements text[],
        difficulty text, measurement text, default_set_min integer, default_rep_min integer
      );
      create table public.training_library_items (
        id uuid, title text, organization_id uuid, status public.training_library_status, reference_enabled boolean,
        generation_excluded boolean, reference_deleted_at timestamptz, reference_signature jsonb, created_at timestamptz
      );
      create table public.training_library_reviews (
        id uuid primary key, title text, training_item_id uuid, organization_id uuid, status text, revision integer,
        primary_goal text, reviewed_at timestamptz, exercises jsonb
      );
      create function auth.uid() returns uuid language sql stable as $$ select gen_random_uuid() $$;
      create function private.has_active_role(uuid, public.organization_role[]) returns boolean language sql stable as $$ select true $$;
      create function private.has_active_coach_client_assignment(uuid, uuid, uuid) returns boolean language sql stable as $$
        select $1 = '${gym}' and $3 = '${client}'
      $$;
      create function private.available_training_resources(uuid) returns text[] language sql stable as $$ select '{}'::text[] $$;
      create function private.generation_exercise_compatible(uuid,uuid) returns boolean language sql stable as $$ select true $$;
      insert into public.organizations values ('${gym}');
      insert into public.profiles values ('${client}'), ('${otherClient}');
      insert into public.exercise_library
      select ('b0000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, exercise, true, null, '{}', 'beginner', 'reps', 2, 8
      from unnest(array['Split Squat','Bird Dog','Glute Bridge','Step Up']) with ordinality names(exercise,n);
      insert into public.training_library_items
      select gen_random_uuid(), title, '${gym}', 'review', true, false, null,
        jsonb_build_object('exerciseIds', (select jsonb_agg('b0000000-0000-4000-8000-' || lpad(n::text,12,'0')) from unnest(moves) n)),
        now() + make_interval(days => precedence)
      from (values ('First draft', array[1,2,3], 4), ('Duplicate', array[3,1,2], 3),
        ('Second draft', array[1,2,4], 2), ('Partial draft', array[4], 1)) as sources(title,moves,precedence);
    `);
    await db.exec(readFileSync(new URL("../../supabase/migrations/20261208181224_rotate_saved_workout_previews.sql", import.meta.url), "utf8"));
    await db.exec("set role authenticated");
    const advance = async (clientId = client) => (await db.query<{ rotation: number }>(
      "select public.advance_saved_workout_planner_rotation($1,$2) as rotation", [gym, clientId],
    )).rows[0].rotation;
    const preview = async (rotation: number) => (await db.query<{ workout: { title: string; variationCount: number } }>(
      "select public.get_saved_workout_planner_preview($1,$2,$3) as workout", [gym, client, rotation],
    )).rows[0].workout;
    const first = await preview(0);
    assert.equal(first.title, "First draft");
    assert.equal(first.variationCount, 2);
    const rotation = await advance();
    assert.equal(rotation, 1);
    const second = await preview(rotation);
    assert.equal(second.title, "Second draft");
    assert.deepEqual(await preview(rotation), second);
    assert.deepEqual(await preview(await advance()), first);
    await db.exec(`
      reset role;
      create function private.available_coach_workout_references(uuid)
      returns table(id uuid, source_scope text, signature jsonb, activated_at timestamptz)
      language sql stable as $$ select null::uuid, null::text, null::jsonb, null::timestamptz where false $$;
    `);
    await db.exec(readFileSync(new URL("../../supabase/migrations/20261210040000_rotate_seven_exercise_workouts.sql", import.meta.url), "utf8"));
    assert.equal(await preview(3), null, "Never return a short draft when fewer than seven movements are compatible");
    await db.exec(`
      insert into public.exercise_library
      select gen_random_uuid(), exercise, true, null, '{}', 'beginner', 'reps', 2, 8
      from unnest(array['Dead Bug', 'Side Plank', 'Calf Raise', 'Wall Push Up']) as exercise;
      set role authenticated;
    `);
    const exercises = async (rotation: number) => (await preview(rotation) as unknown as { exercises: { name: string }[] }).exercises.map(row => row.name);
    const third = await exercises(await advance());
    assert.equal(new Set(third).size, 7);
    const fourth = await exercises(await advance());
    assert.equal(new Set(fourth).size, 7);
    assert.notDeepEqual([...third].sort(), [...fourth].sort());
    assert.deepEqual(await exercises(4), fourth);
    await assert.rejects(advance(otherClient), { code: "42501" });
    await assert.rejects(db.query("select * from private.saved_workout_planner_rotations"), { code: "42501" });
  } finally {
    await db.close();
  }
});
