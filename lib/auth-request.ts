import "server-only";

import { cookies } from "next/headers";
import { clearEnrollmentHandoff } from "@/lib/enrollment";

export const SIGNUP_INVITE_COOKIE = "ravoge_signup_invite";
export const SIGNUP_OWNER_TOKEN_COOKIE = "ravoge_signup_owner_token";
export const SIGNUP_ORGANIZATION_COOKIE = "ravoge_signup_organization";
export const SIGNUP_CLIENT_COOKIE = "ravoge_signup_client";

export function asString(value: FormDataEntryValue | null) {
  return typeof value === "string" ? value.trim() : "";
}

export function logAuthError(scope: string, error: { code?: string; status?: number } | null) {
  console.error(`[Ravoge auth] ${scope}`, {
    code: error?.code ?? "unknown",
    status: error?.status ?? "unknown",
  });
}

export async function setSignupCookie(name: string, value: string) {
  const cookieStore = await cookies();
  cookieStore.set(name, value, {
    httpOnly: true,
    maxAge: 7 * 24 * 60 * 60,
    path: "/",
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  });
}

export async function clearSignupCookies() {
  const cookieStore = await cookies();
  cookieStore.delete(SIGNUP_INVITE_COOKIE);
  cookieStore.delete(SIGNUP_OWNER_TOKEN_COOKIE);
  cookieStore.delete(SIGNUP_ORGANIZATION_COOKIE);
  cookieStore.delete(SIGNUP_CLIENT_COOKIE);
  await clearEnrollmentHandoff();
}
