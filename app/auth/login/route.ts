import { asString } from "@/lib/auth-request";
import type { LoginError } from "@/lib/login-form";
import { authenticateWithPassword } from "@/lib/password-login";

const noStore = { "Cache-Control": "private, no-store" };

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  const host = request.headers.get("host");
  // A native form under the no-referrer policy can send Origin: null.
  const sameOrigin = origin === url.origin ||
    (host && origin === `${url.protocol}//${host}`) ||
    ((!origin || origin === "null") && request.headers.get("sec-fetch-site") === "same-origin");
  if (!sameOrigin) return new Response(null, { status: 403, headers: noStore });

  const wantsJson = request.headers.get("accept") === "application/json";

  function errorResponse(error: LoginError, status: number, enrollment?: string) {
    if (wantsJson) return Response.json({ error }, { status, headers: noStore });

    const params = new URLSearchParams({ error });
    if (enrollment) params.set("enrollment", enrollment);
    return new Response(null, {
      status: 303,
      headers: { ...noStore, Location: `/login?${params}` },
    });
  }

  const form = await request.formData().catch(() => null);
  if (!form) return errorResponse("missing-credentials", 400);

  // Authenticated destinations come from the server-side membership lookup.
  const result = await authenticateWithPassword(form);
  if ("error" in result) {
    const status = result.error === "missing-credentials" ? 400 : 401;
    return errorResponse(result.error, status, asString(form.get("invitationToken")));
  }

  if (wantsJson) return Response.json(result, { headers: noStore });
  return new Response(null, {
    status: 303,
    headers: { ...noStore, Location: result.destination },
  });
}
