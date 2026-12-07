import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("approval accepts a coach-added exercise from the current gym and rejects an uncredited addition", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create schema auth; create schema private;
      create role authenticated;
      create function auth.uid() returns uuid language sql stable as $$ select current_setting('request.jwt.claim.sub',true)::uuid $$;
      create type public.organization_role as enum('coach','owner','client');
      create table public.generated_prescriptions(id uuid primary key, organization_id uuid, client_user_id uuid, coach_user_id uuid,
        generation_context jsonb, final_prescription jsonb);
      create function private.has_active_role(uuid, public.organization_role[]) returns boolean language sql as $$ select true $$;
      create function private.can_manage_client_domain(uuid, uuid) returns boolean language sql as $$ select true $$;
      create function public.get_pound_generation_input(uuid) returns jsonb language sql as $$
        select '{"knowledgeCatalog":[{"id":"gym-source","segments":[{"key":"row_1","exerciseIds":["first","coach-added"]}]}]}'::jsonb
      $$;
      create function public.approve_pound_before_spots(uuid,text,text,date,smallint,jsonb) returns uuid
      language plpgsql as $$ begin update public.generated_prescriptions set final_prescription=$6 where id=$1; return $1; end $$;
    `);
    const sql = await readFile(new URL("../../supabase/migrations/20261207223915_allow_coach_gym_exercise_additions.sql", import.meta.url), "utf8");
    await db.exec(sql);
    const [draft, org, client, coach, other] = Array.from({ length: 5 }, (_, i) => `ce000000-0000-4000-8000-00000000000${i + 1}`);
    const audit = { rows: [{ exerciseId: "first", referenceId: "gym-source", segmentKey: "row_1" }] };
    await db.query("insert into public.generated_prescriptions values($1,$2,$3,$4,$5,'[]')", [draft, org, client, coach, { provenanceAudit: audit }]);
    const actor = async (id: string) => {
      await db.exec("reset role; set role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
    };
    const row = (id: string) => ({ libraryExerciseId: id, sets: 2, protocol: { block: "strength" } });
    const approval = (added: string) => db.query("select public.approve_pound_prescription($1,'Workout',null,'2027-01-05',30::smallint,$2::jsonb)",
      [draft, [row("first"), row(added)]]);
    await actor(other);
    await assert.rejects(approval("coach-added"), /assigned trainer/);
    await actor(coach);
    await assert.rejects(approval("non-gym-exercise"), /missing a compatible gym reference/);
    await db.exec("reset role");
    const stored = () => db.query<{ final_prescription: unknown[]; generation_context: Record<string, unknown> }>("select final_prescription, generation_context from public.generated_prescriptions where id=$1", [draft]);
    assert.deepEqual((await stored()).rows[0].final_prescription, []);

    await actor(coach);
    await approval("coach-added");
    await db.exec("reset role");
    const approved = (await stored()).rows[0];
    assert.deepEqual(approved.final_prescription, [row("first"), row("coach-added")]);
    assert.deepEqual(approved.generation_context.provenanceAudit, audit);
    assert.deepEqual(approved.generation_context.coachAddedGymSources, [{ exerciseId: "coach-added", referenceId: "gym-source", segmentKey: "row_1" }]);
    assert.deepEqual(approved.generation_context.assignedProvenanceRatio, { gymBouts: 4, totalBouts: 4, gymPercentage: 100 });
  } finally {
    await db.close();
  }
});
