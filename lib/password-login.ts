import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

import { ACCESS_COOKIE } from "@/lib/access-selection";
import { dashboardForRole, getAccountType, getActiveMembership, onboardingForRole } from "@/lib/auth";
import { asString, clearSignupCookies, logAuthError, SIGNUP_OWNER_TOKEN_COOKIE } from "@/lib/auth-request";
import { clearEnrollmentHandoff, getEnrollmentHandoff } from "@/lib/enrollment";
import type { LoginError } from "@/lib/login-form";
import { createClient } from "@/lib/supabase/server";

async function destinationForAuthenticatedUser(userId: string, supabase: SupabaseClient) {
  const membership = await getActiveMembership(userId, supabase);
  if (membership) return dashboardForRole(membership.role);
  const accountType = await getAccountType(userId, supabase);
  if (accountType === "coach" || accountType === "client") {
    return onboardingForRole(accountType);
  }
  return null;
}

type PasswordLoginResult = { error: LoginError } | { destination: string };

export async function authenticateWithPassword(formData: FormData): Promise<PasswordLoginResult> {
  const email = asString(formData.get("email")).toLowerCase();
  const password = asString(formData.get("password"));
  const enrollment = await getEnrollmentHandoff();
  const invitationToken = asString(formData.get("invitationToken")) || enrollment?.token || "";
  if (!email || !password) {
    return { error: "missing-credentials" };
  }

  (await cookies()).delete(ACCESS_COOKIE);
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    if (error) logAuthError("password sign in", error);
    return { error: "invalid-credentials" };
  }

  if (invitationToken) {
    const { error: invitationError } = await supabase.rpc(
      "accept_organization_enrollment",
      { enrollment_token: invitationToken },
    );
    if (invitationError) {
      logAuthError("existing-user invitation acceptance", invitationError);
      return { error: "invalid-enrollment" };
    }
    await clearEnrollmentHandoff();
  }
  let membership = await getActiveMembership(data.user.id, supabase);
  if (membership) {
    await clearEnrollmentHandoff();
    return { destination: dashboardForRole(membership.role) };
  }

  const identityDestination = await destinationForAuthenticatedUser(data.user.id, supabase);
  if (identityDestination) return { destination: identityDestination };

  const cookieStore = await cookies();
  const ownerSignupToken = cookieStore.get(SIGNUP_OWNER_TOKEN_COOKIE)?.value;
  if (ownerSignupToken) {
    const { error: ownerError } = await supabase.rpc("complete_owner_signup", {
      confirmed_gym_name: null,
      signup_token: ownerSignupToken,
    });
    if (!ownerError) {
      membership = await getActiveMembership(data.user.id, supabase);
      if (membership) {
        await clearSignupCookies();
        return { destination: dashboardForRole(membership.role) };
      }
    } else {
      logAuthError("owner signup recovery token", ownerError);
    }
  }

  const { data: canRecover, error: recoveryError } = await supabase.rpc("has_pending_owner_signup");
  if (recoveryError) logAuthError("owner recovery lookup", recoveryError);
  return { destination: canRecover ? "/signup/owner/recover" : "/signup/identity" };
}
