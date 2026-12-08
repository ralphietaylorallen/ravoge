import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ModuleKind, transpileModule } from "typescript";
import * as agreements from "../../lib/client-agreements.ts";
import { normalizeInvitationEmail, parseInvitationEmails, MAX_BULK_INVITATIONS } from "../../lib/invitation-input.ts";

// Execute the real Server Action, replacing only its Auth/DB/request boundaries.
// Membership role/org remain the existing RPC's authority; no real identities are used.
function harness(valid = true) {
  let accepted = false;
  let signed = false;
  const signups: Array<Record<string, unknown>> = [];
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const supabase = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      if (name === "get_organization_enrollment_handoff") return { data: valid ? [{ email: "client@example.test", role: "client", enrollment_kind: "email_invitation" }] : [], error: null };
      if (name === "accept_client_signup_agreements") { signed = true; return { error: null }; }
      if (name === "accept_organization_enrollment") {
        assert.equal(signed, true, "Signing must precede invitation provisioning");
        accepted = true;
        return { data: "client", error: null };
      }
      throw new Error(`Unexpected RPC ${name}`);
    },
    auth: {
      signUp: async (args: Record<string, unknown>) => { signups.push(args); return { data: { session: {}, user: { id: "test-client" } }, error: null }; },
      getUser: async () => ({ data: { user: { id: "test-client" } }, error: null }),
    },
  };
  const storedCookies = new Map<string, { value: string }>();
  const cookies = { get: storedCookies.get.bind(storedCookies), set: (name: string, value: string) => storedCookies.set(name, { value }), delete: storedCookies.delete.bind(storedCookies) };
  const dependencies: Record<string, unknown> = {
    "@/lib/client-agreements": agreements,
    "@/lib/access-selection": { ACCESS_COOKIE: "ravoge_view" },
    "node:crypto": { createHash, randomBytes },
    "next/cache": { revalidatePath: () => {} },
    "next/headers": { cookies: async () => cookies, headers: async () => ({ get: () => "ravoge.com" }) },
    "next/navigation": { redirect: (path: string) => { throw new Error(`redirect:${path}`); } },
    "@/lib/auth": { getActiveMembership: async () => accepted ? { role: "client", organization_id: "record-gym" } : null, dashboardForRole: (role: string) => `/${role}`, getVerifiedUser: async () => ({ userId: "test-client", supabase }) },
    "@/lib/enrollment": { getEnrollmentHandoff: async () => null, clearEnrollmentHandoff: async () => {} },
    "@/lib/supabase/server": { createClient: async () => supabase },
    "@/lib/invitation-email": { sendInvitationEmail: () => { throw new Error("Signup must not send another invitation"); } },
    "@/lib/invitation-input": { normalizeInvitationEmail, parseInvitationEmails, MAX_BULK_INVITATIONS },
  };
  function load(path: string) {
    const source = transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), { compilerOptions: { module: ModuleKind.CommonJS } }).outputText;
    const exports: Record<string, (...args: unknown[]) => Promise<{ status: string; message?: string }>> = {};
    new Function("require", "exports", source)((name: string) => {
      if (name === "server-only") return {};
      if (!(name in dependencies)) throw new Error(`Unexpected dependency ${name}`);
      return dependencies[name];
    }, exports);
    return exports;
  }

  dependencies["@/lib/auth-request"] = load("../../lib/auth-request.ts");
  const exports = load("../../app/auth/actions.ts");
  const form = () => {
    const value = new FormData();
    Object.entries({ fullName: "Test Client", email: "client@example.test", password: "SyntheticPassword123", confirmPassword: "SyntheticPassword123", invitationToken: "synthetic-client-token-00000000000000", role: "owner", organizationId: "forged-gym" }).forEach(([key, item]) => value.set(key, item));
    value.set("clientAgreementsVersion", agreements.CLIENT_AGREEMENTS_VERSION);
    value.set("acceptClientWaiver", "yes");
    value.set("acceptClientPrivacy", "yes");
    return value;
  };
  return { signups, rpcCalls, form, signup: exports.signupAction, sign: exports.completeIdentitySetupAction };
}

test("Client invitation rejects owner/coach route tampering, recipient mismatch and invalid token before account creation", async () => {
  for (const role of ["owner", "coach"]) {
    const h = harness(); const result = await h.signup(role, {}, h.form());
    assert.equal(result.status, "error"); assert.equal(h.signups.length, 0);
  }
  const wrong = harness(); const form = wrong.form(); form.set("email", "unrelated@example.test");
  assert.equal((await wrong.signup("client", {}, form)).status, "error"); assert.equal(wrong.signups.length, 0);
  const invalid = harness(false);
  assert.equal((await invalid.signup("client", {}, invalid.form())).status, "error"); assert.equal(invalid.signups.length, 0);
});

test("Client signup creates credentials first and consumes the invitation only after signing", async () => {
  const h = harness();
  const credentials = h.form();
  credentials.delete("acceptClientWaiver");
  credentials.delete("acceptClientPrivacy");
  await assert.rejects(h.signup("client", {}, credentials), /redirect:\/signup\/identity\?status=agreements-required$/);
  assert.equal(h.signups.length, 1);
  assert.deepEqual((h.signups[0].options as { data: object }).data, { full_name: "Test Client" });
  assert.equal(h.rpcCalls.some(call => call.name === "accept_organization_enrollment"), false);
  assert.equal(h.rpcCalls.some(call => call.name === "accept_client_signup_agreements"), false);
  await assert.rejects(h.sign("client", h.form()), /redirect:\/client$/);
  const acceptance = h.rpcCalls.find(call => call.name === "accept_organization_enrollment")!;
  assert.deepEqual(Object.keys(acceptance.args), ["enrollment_token"]);
});

test("the signing step rejects either missing checkbox or a stale agreement", async () => {
  for (const field of ["acceptClientWaiver", "acceptClientPrivacy", "clientAgreementsVersion"]) {
    const h = harness();
    const form = h.form();
    form.delete(field);
    await assert.rejects(h.sign("client", form), /status=agreements-required$/);
    assert.equal(h.rpcCalls.length, 0);
  }
  const h = harness();
  const stale = h.form();
  stale.set("clientAgreementsVersion", "older-version");
  await assert.rejects(h.sign("client", stale), /status=agreements-required$/);
  assert.equal(h.rpcCalls.length, 0);
});
