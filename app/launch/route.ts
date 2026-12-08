import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { dashboardForRole, getAccountType, getActiveMembership, onboardingForRole } from "@/lib/auth";
import { setSignupCookie, SIGNUP_CLIENT_COOKIE, SIGNUP_INVITE_COOKIE } from "@/lib/auth-request";
import { CLIENT_AGREEMENTS_PATH } from "@/lib/client-agreements";
import { ENROLLMENT_HANDOFF_COOKIE, getEnrollmentHandoff } from "@/lib/enrollment";
import { createClient } from "@/lib/supabase/server";

function redirectResponse(request: NextRequest, destination: string, consume = false) {
  const response = NextResponse.redirect(new URL(destination, request.url));
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  if (consume) response.cookies.delete(ENROLLMENT_HANDOFF_COOKIE);
  return response;
}

async function continueEnrollmentAfterSigning(request: NextRequest, token: string, userId: string) {
  await setSignupCookie(SIGNUP_INVITE_COOKIE, token);
  await setSignupCookie(SIGNUP_CLIENT_COOKIE, userId);
  return redirectResponse(request, CLIENT_AGREEMENTS_PATH, true);
}

export async function GET(request: NextRequest) {
  const queryToken = request.nextUrl.searchParams.get("enrollment")?.trim() ?? "";
  if (queryToken) {
    const { getOrganizationEnrollmentContext } = await import("@/lib/invitations");
    const enrollment = await getOrganizationEnrollmentContext(queryToken);
    if (!enrollment) {
      return redirectResponse(request, "/login?status=invalid-invitation", true);
    }

    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    if (data.user) {
      const { error } = await supabase.rpc("accept_organization_enrollment", {
        enrollment_token: queryToken,
      });
      if (error?.code === "RV001") return continueEnrollmentAfterSigning(request, queryToken, data.user.id);
      if (error) {
        return redirectResponse(
          request,
          `/${enrollment.role}/install?status=${enrollment.enrollmentKind === "organization_qr" ? "membership-conflict" : "invalid-invitation"}`,
          true,
        );
      }
      const acceptedMembership = await getActiveMembership(data.user.id, supabase);
      return acceptedMembership
        ? redirectResponse(request, `${dashboardForRole(acceptedMembership.role)}?from=enrollment`, true)
        : redirectResponse(request, "/login?status=membership-unavailable", true);
    }

    const destination = enrollment.accountExists ? "/login" : `/signup/${enrollment.role}`;
    const response = redirectResponse(
      request,
      `${destination}?enrollment=${encodeURIComponent(queryToken)}`,
    );
    response.cookies.set(ENROLLMENT_HANDOFF_COOKIE, queryToken, {
      httpOnly: true,
      maxAge: 2 * 60 * 60,
      path: "/",
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    });
    return response;
  }
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  const membership = data.user ? await getActiveMembership(data.user.id, supabase) : null;
  const handoff = await getEnrollmentHandoff();
  if (membership && handoff) {
    const { error } = await supabase.rpc("accept_organization_enrollment", {
      enrollment_token: handoff.token,
    });
    return error
      ? redirectResponse(request, `/${handoff.enrollment.role}/install?status=membership-conflict`, true)
      : redirectResponse(request, `${dashboardForRole(membership.role)}?from=enrollment`, true);
  }
  if (membership) return redirectResponse(request, dashboardForRole(membership.role), true);
  if (!handoff) {
    if (data.user && request.cookies.get(SIGNUP_CLIENT_COOKIE)?.value === data.user.id) {
      return redirectResponse(request, CLIENT_AGREEMENTS_PATH, true);
    }
    if (data.user && await getAccountType(data.user.id, supabase) === "client") {
      return redirectResponse(request, onboardingForRole("client"), true);
    }
    return redirectResponse(request, "/login", true);
  }
  if (!data.user) {
    return redirectResponse(
      request,
      handoff.enrollment.accountExists ? "/login" : `/signup/${handoff.enrollment.role}`,
    );
  }

  const { error } = await supabase.rpc("accept_organization_enrollment", {
    enrollment_token: handoff.token,
  });
  if (error?.code === "RV001") return continueEnrollmentAfterSigning(request, handoff.token, data.user.id);
  if (error) {
    return redirectResponse(
      request,
      `/${handoff.enrollment.role}/install?status=invalid-invitation`,
      true,
    );
  }
  const acceptedMembership = await getActiveMembership(data.user.id, supabase);
  return acceptedMembership
    ? redirectResponse(request, `${dashboardForRole(acceptedMembership.role)}?from=enrollment`, true)
    : redirectResponse(request, "/login?status=membership-unavailable", true);
}
