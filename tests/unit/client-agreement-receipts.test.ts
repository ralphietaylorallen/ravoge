import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

import { CLIENT_AGREEMENTS_VERSION } from "../../lib/client-agreements.ts";

test("client agreement receipts are atomic, private, and required for new Client identities", async () => {
  const db = new PGlite();
  const existing = "00000000-0000-4000-8000-000000000001";
  const accepted = "00000000-0000-4000-8000-000000000002";
  const missing = "00000000-0000-4000-8000-000000000003";
  const stale = "00000000-0000-4000-8000-000000000004";
  try {
    await db.exec(`
      create schema auth;
      create schema private;
      create role anon;
      create role authenticated;
      grant usage on schema private to authenticated;
      create type public.organization_role as enum ('owner','coach','client');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
      $$;
      create table auth.users(id uuid primary key, created_at timestamptz default now(), raw_user_meta_data jsonb default '{}');
      create table public.profiles(id uuid primary key references auth.users(id) on delete cascade, account_type public.organization_role);
      grant select, update on public.profiles to authenticated;
    `);
    await db.query("insert into auth.users(id,created_at) values ($1,now()-interval '1 day')", [existing]);
    await db.exec(readFileSync(new URL("../../supabase/migrations/20261208161000_client_signup_agreements.sql", import.meta.url), "utf8"));
    await db.exec(readFileSync(new URL("../../supabase/migrations/20261208174054_check_client_signup_agreements.sql", import.meta.url), "utf8"));
    function metadata(version: string) {
      return JSON.stringify({ ravoge_client_agreements: { version, waiver: true, privacy: true } });
    }
    await assert.rejects(
      db.query("insert into auth.users(id,raw_user_meta_data) values ($1,$2)", [stale, metadata("old")]),
      /both current client agreements/,
    );
    assert.equal((await db.query("select id from auth.users where id=$1", [stale])).rows.length, 0);
    await db.query("insert into auth.users(id,raw_user_meta_data) values ($1,$2),($3,'{}')", [accepted, metadata(CLIENT_AGREEMENTS_VERSION), missing]);
    await db.exec("insert into public.profiles(id) select id from auth.users");
    const firstReceipt = (await db.query<{ accepted_at: Date }>("select accepted_at from private.client_signup_agreement_receipts where user_id=$1", [accepted])).rows[0];
    assert.ok(firstReceipt?.accepted_at);
    await db.query("update auth.users set raw_user_meta_data=$2 where id=$1", [missing, metadata(CLIENT_AGREEMENTS_VERSION)]);
    await db.exec("set role authenticated");
    const actor = (id: string) => db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
    const initialize = (id: string) => db.query("update public.profiles set account_type='client' where id=$1", [id]);
    const hasSigned = async () => (await db.query<{ signed: boolean }>("select public.has_current_client_signup_agreements() as signed")).rows[0]?.signed;
    await actor(missing);
    assert.equal(await hasSigned(), false);
    await assert.rejects(initialize(missing), { code: "RV001" });
    await assert.rejects(db.query("select public.accept_client_signup_agreements($1,true,false)", [CLIENT_AGREEMENTS_VERSION]), { code: "22023" });
    await db.query("select public.accept_client_signup_agreements($1,true,true)", [CLIENT_AGREEMENTS_VERSION]);
    assert.equal(await hasSigned(), true);
    await initialize(missing);
    await assert.rejects(db.query("select * from private.client_signup_agreement_receipts"), { code: "42501" });
    await actor(accepted);
    assert.equal(await hasSigned(), true);
    await initialize(accepted);
    await db.query("select public.accept_client_signup_agreements($1,true,true)", [CLIENT_AGREEMENTS_VERSION]);
    await actor(existing);
    await initialize(existing);
    assert.equal(await hasSigned(), false, "An older Client must sign on first app access");
    await db.query("select public.accept_client_signup_agreements($1,true,true)", [CLIENT_AGREEMENTS_VERSION]);
    assert.equal(await hasSigned(), true);
    await db.exec("reset role");
    const finalReceipt = (await db.query<{ accepted_at: Date }>("select accepted_at from private.client_signup_agreement_receipts where user_id=$1", [accepted])).rows[0];
    assert.equal(finalReceipt.accepted_at.toISOString(), firstReceipt.accepted_at.toISOString());
    assert.equal((await db.query("select user_id from private.client_signup_agreement_receipts")).rows.length, 3);
  } finally {
    await db.close();
  }
});
