import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { readWorkoutImport } from "../../lib/coach-workout-import.ts";

test("coach imports handle note workouts, quoted multiline CSV, and movement rows", async () => {
  const expected = ["Day 1\nSplit Squat\nBird Dog", "Day 2\nGlute Bridge"];
  const notes = new File([expected.join("\r\n\r\n")], "program.txt");
  assert.deepEqual((await Array.fromAsync(readWorkoutImport(notes))).map(row => row.text), expected);

  const csv = new File(["Workout,Exercise,Goal,Duration Minutes\r\nA,Split Squat,Strength,45\r\nA,\"Bird Dog\n3 x 8\",,\r\nB,Glute Bridge,,\r\n"], "program.csv");
  const rows = await Array.fromAsync(readWorkoutImport(csv));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].goal, "strength");
  assert.equal(rows[0].duration, "45");
  assert.match(rows[0].text, /Split Squat[\s\S]*Bird Dog\n3 x 8/);
  assert.match(rows[1].text, /Glute Bridge/);

  const large = new File(["Notes\n", (Array.from({ length: 3000 }, (_, i) => `"${i} Split Squat\nBird Dog"\n`)).join("")], "workouts.csv");
  assert.equal((await Array.fromAsync(readWorkoutImport(large))).length, 3000);
});

test("coach uploads activate atomically, isolate personal generation and support reversible owner sharing", async () => {
  const db = new PGlite();
  const uid = (number: number) => `a1000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
  const [gym, otherGym, coach, teammate, owner, outsider, client, intake, upload] =
    Array.from({ length: 9 }, (_, index) => uid(index + 1));
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create schema private;
      grant usage on schema auth, private to authenticated;
      create type public.organization_role as enum ('coach', 'owner', 'client');
      create type public.training_library_status as enum ('draft', 'review', 'published', 'archived');
      create table public.organizations (id uuid primary key);
      create table public.profiles (id uuid primary key);
      create table private.member_roles (id uuid default gen_random_uuid(), organization_id uuid, user_id uuid, role public.organization_role);
      create table public.client_intakes (id uuid, organization_id uuid, client_user_id uuid, version int, primary_goal text);
      create table public.exercise_library (id uuid, name text, is_active boolean, organization_id uuid,
        equipment_requirements text[], difficulty text, measurement text, default_set_min int, default_rep_min int);
      create table public.training_library_items (id uuid, title text, organization_id uuid, status public.training_library_status,
        reference_enabled bool, generation_excluded bool, reference_deleted_at timestamptz, reference_signature jsonb, created_at timestamptz);
      create table public.training_library_reviews (id uuid primary key, title text, training_item_id uuid, organization_id uuid,
        status text, revision int, primary_goal text, reviewed_at timestamptz, exercises jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
      $$;
      create function private.selected_membership() returns table(id uuid, role public.organization_role)
        language sql stable security definer as $$
          select m.id,m.role from private.member_roles m where m.user_id = auth.uid()
          and m.role::text = current_setting('request.test.view',true)
          and m.organization_id::text = current_setting('request.test.gym',true)
        $$;
      create function private.has_active_role(uuid, public.organization_role[]) returns boolean language sql stable security definer as $$
        select exists(select 1 from private.member_roles where organization_id=$1 and role=any($2) and user_id=auth.uid())
      $$;
      create function private.has_active_coach_client_assignment(uuid, uuid, uuid) returns boolean language sql stable as $$
        select $1 = '${gym}' and $2 in ('${coach}', '${teammate}') and $3 = '${client}'
      $$;
      create function private.available_training_resources(uuid) returns text[] language sql stable as $$ select '{}'::text[] $$;
      create function private.generation_exercise_compatible(uuid,uuid) returns boolean language sql stable as $$
        select $1 <> '${uid(14)}'
      $$;
      create function private.workout_knowledge_catalog(uuid,uuid) returns jsonb language sql stable as $$
        select jsonb_build_array(jsonb_build_object('title','Existing gym reference'))
      $$;
      create function public.test_catalog(gym_id uuid,intake_id uuid) returns jsonb language plpgsql stable security definer as $$
        begin return private.workout_knowledge_catalog(gym_id,intake_id); end
      $$;
      insert into public.organizations values ('${gym}'), ('${otherGym}');
      insert into public.profiles values ('${coach}'), ('${teammate}'), ('${owner}'), ('${outsider}'), ('${client}');
      insert into private.member_roles (organization_id,user_id,role) values
        ('${gym}','${coach}','coach'), ('${gym}','${coach}','client'), ('${gym}','${teammate}','coach'),
        ('${gym}','${owner}','owner'), ('${otherGym}','${outsider}','owner');
      insert into public.client_intakes values ('${intake}','${gym}','${client}',1,'strength');
      insert into public.exercise_library values
        ('${uid(11)}','Split Squat',true,null,'{}','beginner','reps',2,8),
        ('${uid(12)}','Bird Dog',true,null,'{}','beginner','reps',2,8),
        ('${uid(13)}','Glute Bridge',true,null,'{}','beginner','reps',2,8),
        ('${uid(14)}','Step Up',true,null,'{}','beginner','reps',2,8);
      insert into public.training_library_items values (gen_random_uuid(),'Shared gym session','${gym}','review',true,false,null,
        jsonb_build_object('exerciseIds', jsonb_build_array('${uid(12)}','${uid(13)}')),now());
    `);
    const migration = (name: string) => readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), "utf8");
    await db.exec(migration("20261208181224_rotate_saved_workout_previews.sql"));
    const existing = migration("20261023045149_gym_reference_library.sql");
    await db.exec(existing.slice(existing.indexOf("create function private.reference_words"), existing.indexOf("create function private.enable_owner_import_reference")));
    await db.exec(migration("20261209162527_coach_workout_library.sql"));
    await db.exec("set role authenticated");
    const act = (user: string, view: string, organization = gym) => db.exec(`
      select set_config('request.jwt.claim.sub','${user}',false),
        set_config('request.test.view','${view}',false), set_config('request.test.gym','${organization}',false)
    `);
    const uploadRows = [{ text: "Split Squat 3 x 8\nStep Up 2 x 6\nRest 60 sec\nPrivate client text.", goal: "strength" }];
    const append = async (offset: number, rows: { text: string }[], finish: boolean) =>
      (await db.query<{ count: number }>("select public.append_coach_workout_import($1,$2,'notes.txt',$3,$4,$5) as count",
        [gym, upload, offset, JSON.stringify(rows), finish])).rows[0].count;
    const list = () => db.query("select filename from public.coach_workout_imports");
    const raw = () => db.query("select content from public.coach_workout_import_rows");
    const catalog = async () => (await db.query<{ refs: { sourceScope?: string; rawStyle?: { exerciseIds: string[]; practiceSets: number[] } }[] }>(
      "select public.test_catalog($1,$2) as refs", [gym, intake])).rows[0].refs;
    const share = async (enabled: boolean) => db.query("select public.set_coach_workout_import_sharing($1,$2,$3)", [gym, upload, enabled]);

    await act(coach, "coach");
    assert.equal(await append(0, uploadRows, false), 1);
    assert.equal(await append(0, uploadRows, false), 1);
    assert.equal((await list()).rows.length, 0);
    assert.equal((await catalog()).length, 1);
    assert.equal(await append(1, [], true), 1);
    assert.equal(await append(1, [], true), 1);
    assert.equal((await list()).rows.length, 1);
    const ownRefs = await catalog();
    assert.equal(ownRefs[1].sourceScope, "coach");
    assert.deepEqual(ownRefs[1].rawStyle?.exerciseIds, [uid(11)]);
    assert.deepEqual(ownRefs[1].rawStyle?.practiceSets, [2, 3]);
    assert.doesNotMatch(JSON.stringify(ownRefs), /Private client text|notes.txt/);
    const workout = (await db.query<{ preview: { title: string; exercises: { name: string }[] } }>(
      "select public.get_saved_workout_planner_preview($1,$2,0) as preview", [gym, client])).rows[0].preview;
    assert.equal(workout.title, "Coach and gym workout");
    assert.deepEqual(workout.exercises.map(exercise => exercise.name), ["Split Squat", "Bird Dog", "Glute Bridge"]);

    await act(coach, "client");
    assert.equal((await list()).rows.length, 0);
    assert.equal((await catalog()).length, 1);
    await assert.rejects(append(0, uploadRows, false), { code: "42501" });

    await act(teammate, "coach");
    assert.equal((await raw()).rows.length, 0);
    assert.equal((await catalog()).length, 1);
    await assert.rejects(share(true), { code: "42501" });
    await act(outsider, "owner", otherGym);
    assert.equal((await list()).rows.length, 0);
    await assert.rejects(share(true), { code: "42501" });

    await act(owner, "owner");
    assert.equal((await raw()).rows.length, 1);
    assert.equal((await catalog()).length, 1);
    await share(true);
    await act(teammate, "coach");
    assert.equal((await raw()).rows.length, 0);
    assert.equal((await catalog())[1].sourceScope, "gym");
    await act(owner, "owner");
    await share(false);
    await act(teammate, "coach");
    assert.equal((await catalog()).length, 1);
  } finally {
    await db.close();
  }
});
