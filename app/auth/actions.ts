"use server";

import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import {
  dashboardForRole,
  getAccountType,
  getActiveMembership,
  getClientAgreementStatus,
  getVerifiedUser,
  onboardingForRole,
  type AccountRole,
  requireRole,
} from "@/lib/auth";
import { sendInvitationEmail } from "@/lib/invitation-email";
import { normalizeInvitationEmail, parseInvitationEmails, MAX_BULK_INVITATIONS } from "@/lib/invitation-input";
import { getEnrollmentHandoff } from "@/lib/enrollment";
import { createClient } from "@/lib/supabase/server";
import { acceptedClientAgreements, CLIENT_AGREEMENTS_PATH, CLIENT_AGREEMENTS_VERSION } from "@/lib/client-agreements";
import { ACCESS_COOKIE } from "@/lib/access-selection";
import {
  asString,
  clearSignupCookies,
  logAuthError,
  setSignupCookie,
  SIGNUP_CLIENT_COOKIE,
  SIGNUP_INVITE_COOKIE,
  SIGNUP_OWNER_TOKEN_COOKIE,
} from "@/lib/auth-request";

export type ActionState = {
  emailDeliveryStatus?: "failed" | "not_configured" | "sent";
  invitationId?: string;
  invitationRole?: AccountRole;
  invitationUrl?: string;
  message?: string;
  recipientEmail?: string;
  status: "idle" | "error" | "success";
};

function validatePassword(password: string) {
  return password.length >= 8 && /[A-Za-z]/.test(password) && /[0-9]/.test(password);
}

function signupErrorMessage(error: { code?: string } | null) {
  if (error?.code === "user_already_exists" || error?.code === "email_exists") {
    return "This email already has a Ravoge account. Sign in instead.";
  }
  return "Ravoge could not create the account right now. Please try again.";
}

async function getRequestOrigin() {
  const headerStore = await headers();
  const forwardedHost = headerStore.get("x-forwarded-host");
  const host = forwardedHost ?? headerStore.get("host") ?? "ravoge.com";
  const isPreview = /^[a-z0-9-]+--ravoge\.netlify\.app$/i.test(host);
  const allowed = host === "ravoge.com" || host === "www.ravoge.com"
    || host === "ravoge.netlify.app" || host.startsWith("localhost:")
    || host.startsWith("127.0.0.1:") || isPreview;
  if (!allowed) return "https://ravoge.com";
  const protocol = host.startsWith("localhost:") || host.startsWith("127.0.0.1:")
    ? "http"
    : "https";
  return `${protocol}://${host}`;
}

export async function completeSignupProvisioning(
  tokens: { invitationToken?: string; ownerSignupToken?: string } = {},
  authenticatedClient?: SupabaseClient,
) {
  const supabase = authenticatedClient ?? await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;

  const existingMembership = await getActiveMembership(data.user.id, supabase);
  if (existingMembership) {
    await clearSignupCookies();
    return existingMembership.role;
  }

  const cookieStore = await cookies();
  const invitationToken = tokens.invitationToken
    ?? cookieStore.get(SIGNUP_INVITE_COOKIE)?.value;
  const ownerSignupToken = tokens.ownerSignupToken
    ?? cookieStore.get(SIGNUP_OWNER_TOKEN_COOKIE)?.value;

  if (invitationToken) {
    const { error: invitationError } = await supabase.rpc(
      "accept_organization_enrollment",
      { enrollment_token: invitationToken },
    );
    if (invitationError) {
      logAuthError("invitation acceptance", invitationError);
      return null;
    }
  } else if (ownerSignupToken) {
    const { error: ownerError } = await supabase.rpc("complete_owner_signup", {
      confirmed_gym_name: null,
      signup_token: ownerSignupToken,
    });
    if (ownerError) {
      logAuthError("owner provisioning", ownerError);
      return null;
    }
  } else {
    return null;
  }

  const membership = await getActiveMembership(data.user.id, supabase);
  if (!membership) return null;
  await clearSignupCookies();
  return membership.role;
}

export async function signupAction(
  role: AccountRole,
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const fullName = asString(formData.get("fullName"));
  const email = asString(formData.get("email")).toLowerCase();
  const password = asString(formData.get("password"));
  const confirmPassword = asString(formData.get("confirmPassword"));
  const organizationName = asString(formData.get("organizationName"));
  const enrollment = await getEnrollmentHandoff();
  const invitationToken = asString(formData.get("invitationToken")) || enrollment?.token || "";
  const hasInvitation = invitationToken.length > 0;

  if (fullName.length < 2 || fullName.length > 120) {
    return { message: "Enter your full name.", status: "error" };
  }
  if (!/^\S+@\S+\.\S+$/.test(email)) {
    return { message: "Enter a valid email address.", status: "error" };
  }
  if (!validatePassword(password)) {
    return { message: "Use at least 8 characters with a letter and a number.", status: "error" };
  }
  if (password !== confirmPassword) {
    return { message: "Passwords do not match.", status: "error" };
  }
  if (role === "owner" && !hasInvitation && organizationName.length < 2) {
    return { message: "Enter your gym name.", status: "error" };
  }

  const supabase = await createClient();
  let ownerSignupToken = "";
  await clearSignupCookies();

  if (hasInvitation) {
    const { data: enrollmentRows, error: contextError } = await supabase.rpc(
      "get_organization_enrollment_handoff",
      { enrollment_token: invitationToken },
    );
    const enrollmentContext = (enrollmentRows as Array<{
      email: string | null;
      enrollment_kind: "email_invitation" | "organization_qr";
      role: AccountRole;
    }> | null)?.[0];
    if (contextError || !enrollmentContext) {
      if (contextError) logAuthError("invitation lookup", contextError);
      return { message: "This enrollment is invalid, disabled, or has expired.", status: "error" };
    }
    if (
      enrollmentContext.role !== role
      || (enrollmentContext.enrollment_kind === "email_invitation" && enrollmentContext.email !== email)
    ) {
      return { message: "This enrollment does not match this account type and email.", status: "error" };
    }
    // The verified invitation record, not the browser's requested route/role,
    // is the authority for this signup. The acceptance RPC derives the gym too.
    role = enrollmentContext.role;
    await setSignupCookie(SIGNUP_INVITE_COOKIE, invitationToken);
  } else if (role === "owner") {
    ownerSignupToken = randomBytes(32).toString("base64url");
    const { error: ownerIntentError } = await supabase.rpc("begin_owner_signup", {
      gym_name: organizationName,
      owner_email: email,
      signup_token: ownerSignupToken,
    });
    if (ownerIntentError) {
      logAuthError("owner signup intent", ownerIntentError);
      return {
        message: "Owner setup could not be prepared. If this email already has an account, sign in instead.",
        status: "error",
      };
    }
    await setSignupCookie(SIGNUP_OWNER_TOKEN_COOKIE, ownerSignupToken);
  }

  const origin = await getRequestOrigin();
  const callbackToken = invitationToken
    ? `&invite=${encodeURIComponent(invitationToken)}`
    : ownerSignupToken
      ? `&owner=${encodeURIComponent(ownerSignupToken)}`
      : "";
  const callbackNext = role === "client" ? CLIENT_AGREEMENTS_PATH : "/signup/complete";
  const { data, error } = await supabase.auth.signUp({
    email,
    options: {
      data: { full_name: fullName },
      emailRedirectTo: `${origin}/auth/confirm?next=${encodeURIComponent(callbackNext)}${callbackToken}`,
    },
    password,
  });

  if (error) {
    logAuthError("account signup", error);
    return { message: signupErrorMessage(error), status: "error" };
  }
  if (role === "client" && data.user) {
    await setSignupCookie(SIGNUP_CLIENT_COOKIE, data.user.id);
    if (data.session) redirect(CLIENT_AGREEMENTS_PATH);
    return {
      message: "Check your email for a confirmation link, or sign in if you already have an account.",
      status: "success",
    };
  }
  if (!data.session || !data.user) {
    return {
      message: "Ravoge could not start your session. Sign in if this account already exists.",
      status: "error",
    };
  }

  if (hasInvitation || role === "owner") {
    const provisionedRole = await completeSignupProvisioning({
      invitationToken: invitationToken || undefined,
      ownerSignupToken: ownerSignupToken || undefined,
    }, supabase);
    if (!provisionedRole) {
      return {
        message: hasInvitation
          ? "Your account is ready, but this enrollment could not be accepted."
          : "Your account is ready, but gym setup needs to be completed.",
        status: "error",
      };
    }
    redirect(dashboardForRole(provisionedRole));
  }

  const { error: identityError } = await supabase.rpc(
    "register_unaffiliated_account_type",
    { intended_type: role },
  );
  if (identityError) {
    logAuthError("unaffiliated account registration", identityError);
    return {
      message: "Your account was created, but profile setup could not be completed. Sign in to retry.",
      status: "error",
    };
  }
  redirect(onboardingForRole(role as "coach" | "client"));
}

export async function recoverOwnerSignupAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const organizationName = asString(formData.get("organizationName"));
  if (organizationName.length < 2 || organizationName.length > 120) {
    return { message: "Enter the gym name used during signup.", status: "error" };
  }

  const { supabase, userId } = await getVerifiedUser();
  if (!userId) return { message: "Sign in again to complete setup.", status: "error" };
  const existingMembership = await getActiveMembership(userId, supabase);
  if (existingMembership) redirect(dashboardForRole(existingMembership.role));

  const { error } = await supabase.rpc("complete_owner_signup", {
    confirmed_gym_name: organizationName,
    signup_token: null,
  });
  if (error) {
    logAuthError("manual owner recovery", error);
    return { message: "That gym name did not match a pending Owner signup.", status: "error" };
  }

  const membership = await getActiveMembership(userId, supabase);
  if (!membership || membership.role !== "owner") {
    return { message: "Owner setup could not be completed.", status: "error" };
  }
  await clearSignupCookies();
  redirect("/owner");
}

export async function requestPasswordResetAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = asString(formData.get("email")).toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) {
    return { message: "Enter a valid email address.", status: "error" };
  }
  const supabase = await createClient();
  const origin = await getRequestOrigin();
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${origin}/auth/confirm?next=/reset-password/update`,
  });
  if (error) logAuthError("password reset request", error);
  return { message: "If that account exists, recovery instructions are on the way.", status: "success" };
}

export async function updatePasswordAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const password = asString(formData.get("password"));
  const confirmPassword = asString(formData.get("confirmPassword"));
  if (!validatePassword(password)) {
    return { message: "Use at least 8 characters with a letter and a number.", status: "error" };
  }
  if (password !== confirmPassword) {
    return { message: "Passwords do not match.", status: "error" };
  }
  const { supabase, userId } = await getVerifiedUser();
  if (!userId) return { message: "Your recovery session has expired.", status: "error" };
  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    logAuthError("password update", error);
    return { message: "Ravoge could not update the password right now.", status: "error" };
  }
  if (await getAccountType(userId, supabase) === "client" && await getClientAgreementStatus(supabase) !== "accepted") {
    redirect(CLIENT_AGREEMENTS_PATH);
  }
  return { message: "Password updated. You can continue to Ravoge.", status: "success" };
}

export async function logoutAction() {
  (await cookies()).delete(ACCESS_COOKIE);
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  await clearSignupCookies();
  revalidatePath("/", "layout");
  redirect("/login");
}

export async function completeIdentitySetupAction(
  role: "coach" | "client",
  formData: FormData,
) {
  const { supabase, userId } = await getVerifiedUser();
  if (!userId) redirect("/login");
  const membership = await getActiveMembership(userId, supabase);
  if (membership && (role !== "client" || membership.role !== "client")) {
    redirect(dashboardForRole(membership.role));
  }
  if (role === "client") {
    const needsWelcome = formData.get("welcome") === "1";
    const welcomeQuery = needsWelcome ? "&welcome=1" : "";
    if (!acceptedClientAgreements(formData)) redirect(`${CLIENT_AGREEMENTS_PATH}${welcomeQuery}`);
    const { error: agreementError } = await supabase.rpc("accept_client_signup_agreements", {
      agreement_version: CLIENT_AGREEMENTS_VERSION,
      waiver: true,
      privacy: true,
    });
    if (agreementError) {
      logAuthError("client agreement recovery", agreementError);
      redirect(`/signup/identity?status=agreement-save-failed${welcomeQuery}`);
    }
    if (membership) redirect(needsWelcome ? "/client/welcome" : dashboardForRole(membership.role));
    const clientRole = await completeSignupProvisioning({}, supabase);
    if (clientRole) redirect(dashboardForRole(clientRole));
  }
  const { error } = await supabase.rpc("register_unaffiliated_account_type", {
    intended_type: role,
  });
  if (error) {
    logAuthError("identity recovery setup", error);
    redirect("/signup?status=identity-setup-failed");
  }
  if (role === "client") await clearSignupCookies();
  redirect(onboardingForRole(role));
}

async function createInvitation(role: AccountRole, formData: FormData): Promise<ActionState> {
  const email = normalizeInvitationEmail(asString(formData.get("email")));
  if (!email) {
    return { message: "Enter a valid email address.", status: "error" };
  }

  const { supabase, userId } = await getVerifiedUser();
  if (!userId) return { message: "Sign in again.", status: "error" };
  const membership = await getActiveMembership(userId, supabase);
  if (!membership) return { message: "Active gym access is required.", status: "error" };
  if (role !== "client" && membership.role !== "owner") return { message: "Only an active Owner can send this invitation.", status: "error" };

  // Preserve the existing pending row on retries; rotate only through the existing RPC.
  if (membership.role === "owner") {
    const { data: pendingInvite, error: lookupError } = await supabase.from("organization_invitations")
      .select("id").eq("organization_id", membership.organization_id).eq("email", email).eq("role", role)
      .is("accepted_at", null).is("revoked_at", null).maybeSingle();
    if (lookupError) return { message: "Invitations could not be checked. Refresh and try again.", status: "error" };
    if (pendingInvite) {
      const resend = new FormData(); resend.set("intent", "resend");
      return refreshInvitationAction(pendingInvite.id, { status: "idle" }, resend);
    }
  }

  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase.rpc("create_organization_invitation", {
    invitation_expires_at: expiresAt,
    invitation_token_hash: tokenHash,
    invited_email: email,
    invited_role: role,
  });
  const invitation = (data as Array<{
    email: string;
    invitation_id: string;
    organization_name: string;
    role: AccountRole;
  }> | null)?.[0];
  if (error || !invitation) {
    if (error) logAuthError("invitation creation", error);
    return {
      message: "The invitation could not be created. Confirm this person is not already a member.",
      status: "error",
    };
  }

  const origin = await getRequestOrigin();
  const path = `/enroll/${role}?token=${encodeURIComponent(token)}`;
  const invitationUrl = `${origin}${path}`;
  const { data: inviter } = await supabase.from("profiles").select("full_name").eq("id", userId).maybeSingle();
  const emailResult = await sendInvitationEmail({
    invitationUrl,
    organizationName: invitation.organization_name,
    recipientEmail: invitation.email,
    role: invitation.role,
    inviterName: inviter?.full_name,
  });
  const { error: deliveryError } = await supabase.rpc(
    "record_organization_invitation_delivery",
    {
      new_delivery_error: emailResult.error,
      new_delivery_status: emailResult.status,
      new_provider_message_id: emailResult.id,
      target_invitation_id: invitation.invitation_id,
    },
  );
  if (deliveryError) logAuthError("invitation delivery status", deliveryError);

  revalidatePath("/owner/team");
  revalidatePath("/owner/apps");
  revalidatePath("/owner/clients");
  revalidatePath("/coach/add-client");
  return {
    emailDeliveryStatus: emailResult.status,
    invitationId: invitation.invitation_id,
    invitationRole: role,
    invitationUrl,
    message: emailResult.status === "sent"
      ? `Invitation sent to ${invitation.email}.`
      : emailResult.status === "not_configured"
        ? "Email delivery is not configured. The secure invitation is ready to copy."
        : emailResult.error ?? "Email delivery failed. The secure invitation is still ready to copy.",
    recipientEmail: invitation.email,
    status: "success",
  };
}

export async function createOwnerInvitationAction(_state: ActionState, formData: FormData) {
  return createInvitation("owner", formData);
}
export async function createCoachInvitationAction(_state: ActionState, formData: FormData) {
  return createInvitation("coach", formData);
}
export async function createClientInvitationAction(_state: ActionState, formData: FormData) {
  return createInvitation("client", formData);
}

export async function revokeInvitationAction(invitationId: string, _state: ActionState): Promise<ActionState> {
  void _state;
  if (!/^[0-9a-f-]{36}$/i.test(invitationId)) {
    return { message: "That invitation is not available.", status: "error" };
  }
  const { supabase, userId } = await getVerifiedUser();
  if (!userId) return { message: "Sign in again.", status: "error" };
  const { error } = await supabase.rpc("revoke_organization_invitation", { target_invitation_id: invitationId });
  if (error) {
    logAuthError("invitation revocation", error);
    return { message: "This invitation could not be revoked.", status: "error" };
  }
  revalidatePath("/owner/team");
  revalidatePath("/coach");
  revalidatePath("/coach/add-client");
  return { message: "Invitation revoked.", status: "success" };
}

export type BulkInvitationState = {
  status: "idle" | "error" | "success";
  message?: string;
  results?: Array<{ email: string; status: string; invitationUrl?: string }>;
};

export async function bulkInviteAction(_state: BulkInvitationState, form: FormData): Promise<BulkInvitationState> {
  const { supabase, membership } = await requireRole("owner");
  const role = String(form.get("role") ?? "");
  const raw = String(form.get("emails") ?? "");
  if (raw.length > 10000) return { status: "error", message: "Use at most 10,000 characters per invitation batch." };
  const parsed = parseInvitationEmails(raw);
  if (!["owner", "coach", "client"].includes(role) || !parsed.emails.length || parsed.invalid.length || parsed.tooMany) {
    return { status: "error", message: `Use one valid email per line, up to ${MAX_BULK_INVITATIONS} unique recipients. Nothing was sent. ${parsed.invalid.length ? `${parsed.invalid.length} invalid line(s).` : ""}` };
  }
  const results: NonNullable<BulkInvitationState["results"]> = [];
  const { data: existing, error: lookupError } = await supabase.from("organization_invitations").select("email").eq("organization_id", membership.organization_id).in("email", parsed.emails).is("accepted_at", null).is("revoked_at", null).gt("expires_at", new Date().toISOString());
  if (lookupError) return { status: "error", message: "Existing invitations could not be checked. Nothing was sent; refresh and try again." };
  const pending = new Set((existing ?? []).map(item => item.email));
  for (let offset = 0; offset < parsed.emails.length; offset += 5) {
    results.push(...await Promise.all(parsed.emails.slice(offset, offset + 5).map(async email => {
      if (pending.has(email)) return { email, status: "already_pending" };
      const single = new FormData(); single.set("email", email);
      const result = await createInvitation(role as AccountRole, single);
      return { email, status: result.status === "error" ? "not_created" : result.emailDeliveryStatus ?? "failed", invitationUrl: result.invitationUrl };
    })));
  }
  return { status: "success", message: `${results.length} recipient(s) processed. ${parsed.duplicates.length} duplicate(s) skipped. Check each result below.`, results };
}

export async function refreshInvitationAction(invitationId: string, _state: ActionState, form: FormData): Promise<ActionState> {
  const { supabase, membership, userId } = await requireRole("owner");
  if (!/^[0-9a-f-]{36}$/i.test(invitationId)) return { status: "error", message: "Invitation unavailable." };
  const resend = form.get("intent") === "resend";
  const { data: pending, error: lookupError } = await supabase.from("organization_invitations")
    .select("delivery_attempted_at, delivery_status, email, role").eq("id", invitationId).eq("organization_id", membership.organization_id)
    .is("accepted_at", null).is("revoked_at", null).maybeSingle();
  if (lookupError || !pending) return { status: "error", message: "Invitation unavailable. Refresh Team and try again." };
  if (resend && pending.delivery_status !== "not_configured" && pending.delivery_attempted_at && Date.now() - Date.parse(pending.delivery_attempted_at) < 60_000) {
    return { status: "error", invitationId, recipientEmail: pending.email, invitationRole: pending.role,
      message: "Please wait one minute before resending. The existing invitation is still valid; you can copy its link below or open Team." };
  }
  const token = randomBytes(32).toString("base64url");
  const { data, error } = await supabase.rpc("refresh_organization_invitation", {
    target_invitation_id: invitationId,
    new_token_hash: createHash("sha256").update(token).digest("hex"),
    new_expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
  });
  const invitation = (data as Array<{ email: string; role: AccountRole; organization_name: string }> | null)?.[0];
  if (error || !invitation) return { status: "error", message: "This invitation cannot be refreshed. Check that it has not been accepted or revoked." };
  const invitationUrl = `${await getRequestOrigin()}/enroll/${invitation.role}?token=${encodeURIComponent(token)}`;
  const { data: inviter } = await supabase.from("profiles").select("full_name").eq("id", userId).maybeSingle();
  const delivery = resend ? await sendInvitationEmail({ invitationUrl, organizationName: invitation.organization_name, recipientEmail: invitation.email, role: invitation.role, inviterName: inviter?.full_name }) : null;
  if (delivery) {
    await supabase.rpc("record_organization_invitation_delivery", {
      target_invitation_id: invitationId, new_delivery_status: delivery.status,
      new_delivery_error: delivery.error, new_provider_message_id: delivery.id,
    });
  }
  revalidatePath("/owner/team");
  revalidatePath("/owner/apps");
  revalidatePath("/owner/clients");
  revalidatePath("/coach/add-client");
  return { status: "success", invitationId, invitationRole: invitation.role, invitationUrl, recipientEmail: invitation.email, emailDeliveryStatus: delivery?.status,
    message: delivery?.status === "sent" ? `Invitation sent to ${invitation.email}.` : delivery?.status === "not_configured" ? "Email is not configured. Copy the new secure link below." : delivery?.status === "failed" ? delivery.error ?? "Email delivery failed. Copy the new secure link below." : "New secure link ready. The previous link no longer works." };
}
