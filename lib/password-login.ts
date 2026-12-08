import "server-only";

import { cookies } from "next/headers";

import { ACCESS_COOKIE } from "@/lib/access-selection";
import { dashboardForRole, getAccountType, getMembershipSelection, onboardingForRole } from "@/lib/auth";
import { asString, clearSignupCookies, logAuthError, setSignupCookie, SIGNUP_CLIENT_COOKIE, SIGNUP_INVITE_COOKIE, SIGNUP_OWNER_TOKEN_COOKIE } from "@/lib/auth-request";
import { CLIENT_AGREEMENTS_PATH } from "@/lib/client-agreements";
import { clearEnrollmentHandoff, getEnrollmentHandoff } from "@/lib/enrollment";
import type { LoginError } from "@/lib/login-form";
import { createClient } from "@/lib/supabase/server";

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
    if (invitationError?.code === "RV001") {
      await setSignupCookie(SIGNUP_INVITE_COOKIE, invitationToken);
      await setSignupCookie(SIGNUP_CLIENT_COOKIE, data.user.id);
      return { destination: CLIENT_AGREEMENTS_PATH };
    }
    if (invitationError) {
      logAuthError("existing-user invitation acceptance", invitationError);
      return { error: "invalid-enrollment" };
    }
    await clearEnrollmentHandoff();
  }
  const { membership, needsSelection } = await getMembershipSelection(data.user.id, supabase);
  if (needsSelection) return { destination: "/access" };
  if (membership) {
    await clearEnrollmentHandoff();
    return { destination: dashboardForRole(membership.role) };
  }

  const accountType = await getAccountType(data.user.id, supabase);
  if (accountType === "coach" || accountType === "client") {
    return { destination: onboardingForRole(accountType) };
  }

  const cookieStore = await cookies();
  if (cookieStore.get(SIGNUP_CLIENT_COOKIE)?.value === data.user.id) {
    return { destination: CLIENT_AGREEMENTS_PATH };
  }
  const ownerSignupToken = cookieStore.get(SIGNUP_OWNER_TOKEN_COOKIE)?.value;
  if (ownerSignupToken) {
    const { error: ownerError } = await supabase.rpc("complete_owner_signup", {
      confirmed_gym_name: null,
      signup_token: ownerSignupToken,
    });
    if (!ownerError) {
      const recovered = await getMembershipSelection(data.user.id, supabase);
      if (recovered.needsSelection) return { destination: "/access" };
      if (recovered.membership) {
        await clearSignupCookies();
        return { destination: dashboardForRole(recovered.membership.role) };
      }
    } else {
      logAuthError("owner signup recovery token", ownerError);
    }
  }

  const { data: canRecover, error: recoveryError } = await supabase.rpc("has_pending_owner_signup");
  if (recoveryError) logAuthError("owner recovery lookup", recoveryError);
  return { destination: canRecover ? "/signup/owner/recover" : "/signup/identity" };
}
