import { redirect } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { ACCESS_COOKIE, parseAccessSelection, selectAuthorizedMembership, type AuthorizedMembership } from "@/lib/access-selection";
import { CLIENT_AGREEMENTS_PATH } from "@/lib/client-agreements";

import { createClient } from "@/lib/supabase/server";

export type AccountRole = "owner" | "coach" | "client";

export const dashboardForRole = (role: AccountRole) => `/${role}`;

export async function getVerifiedUser() {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const subject = data?.claims?.sub;

  if (error || typeof subject !== "string") {
    return { supabase, userId: null };
  }

  return { supabase, userId: subject };
}

export async function getActiveMemberships(
  userId: string,
  authenticatedClient?: SupabaseClient,
) {
  const supabase = authenticatedClient ?? await createClient();
  const { data, error } = await supabase.rpc("get_my_authorized_views");
  if (error) throw new Error("Ravoge access could not be verified. Please retry.");
  // The RPC derives the identity from auth.uid(), never from this argument.
  return ((data ?? []) as (AuthorizedMembership & { user_id: string })[])
    .filter(m => m.user_id === userId && m.status === "active" && ["owner", "coach", "client"].includes(m.role));
}

export async function getMembershipSelection(userId: string, authenticatedClient?: SupabaseClient) {
  const memberships = await getActiveMemberships(userId, authenticatedClient);
  const selection = parseAccessSelection((await cookies()).get(ACCESS_COOKIE)?.value);
  const membership = selectAuthorizedMembership(memberships, selection);
  return { membership, needsSelection: !membership && memberships.length > 0 };
}

export async function getActiveMembership(userId: string, authenticatedClient?: SupabaseClient) {
  const { membership, needsSelection } = await getMembershipSelection(userId, authenticatedClient);
  // Ambiguous access goes to the chooser, never an arbitrary organization.
  if (needsSelection) redirect("/access");
  return membership;
}

export async function getAccountType(
  userId: string,
  authenticatedClient?: SupabaseClient,
) {
  const supabase = authenticatedClient ?? await createClient();
  const { data } = await supabase
    .from("profiles")
    .select("account_type")
    .eq("id", userId)
    .maybeSingle();
  return data && ["owner", "coach", "client"].includes(data.account_type)
    ? data.account_type as AccountRole
    : null;
}

export const onboardingForRole = (role: Extract<AccountRole, "coach" | "client">) =>
  `/${role}/onboarding`;

export async function getClientAgreementStatus(supabase: SupabaseClient) {
  const { data, error } = await supabase.rpc("has_current_client_signup_agreements");
  if (error || typeof data !== "boolean") return "unavailable";
  return data ? "accepted" : "required";
}

async function requireClientAgreements(role: AccountRole, supabase: SupabaseClient) {
  if (role === "client" && await getClientAgreementStatus(supabase) !== "accepted") {
    redirect(CLIENT_AGREEMENTS_PATH);
  }
}

export async function requireRole(expectedRole: AccountRole) {
  const { supabase, userId } = await getVerifiedUser();
  if (!userId) redirect(`/login?next=/${expectedRole}`);

  const membership = await getActiveMembership(userId, supabase);
  if (!membership) {
    const accountType = await getAccountType(userId, supabase);
    if (accountType === "coach" || accountType === "client") {
      redirect(onboardingForRole(accountType));
    }
    if (accountType === "owner") redirect("/signup/owner/recover");
    redirect("/signup?status=membership-required");
  }
  if (membership.role !== expectedRole) {
    redirect(dashboardForRole(membership.role));
  }
  await requireClientAgreements(membership.role, supabase);

  return { membership, supabase, userId };
}

export async function requireUnaffiliatedRole(
  expectedRole: Extract<AccountRole, "coach" | "client">,
) {
  const { supabase, userId } = await getVerifiedUser();
  if (!userId) redirect(`/login?next=/${expectedRole}/onboarding`);

  const membership = await getActiveMembership(userId, supabase);
  if (membership) redirect(dashboardForRole(membership.role));

  const accountType = await getAccountType(userId, supabase);
  if (accountType !== expectedRole) {
    if (accountType === "coach" || accountType === "client") {
      redirect(onboardingForRole(accountType));
    }
    redirect("/signup");
  }
  await requireClientAgreements(accountType, supabase);

  return { accountType, supabase, userId };
}

/** Active training access; selected gym/view is still verified by the database. */
export async function requireTrainerRole() {
  const { supabase, userId } = await getVerifiedUser();
  if (!userId) redirect("/login");
  const membership = await getActiveMembership(userId, supabase);
  if (!membership || (membership.role !== "coach" && membership.role !== "owner")) redirect(membership ? dashboardForRole(membership.role) : "/access");
  return { membership, supabase, userId };
}
