import { getEmailSender } from "../../../lib/email-sender.ts";
import { normalizeInvitationEmail } from "../../../lib/invitation-input.ts";

const inbox = "hello@ravoge.com";
const maxRequestBytes = 16 * 1024;
const failed = "We couldn’t send your message. Try again or email us directly.";

function reply(status: number, error?: string) {
  return Response.json(error ? { error } : { sent: true }, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  const sameOrigin = origin === url.origin ||
    (host && origin === `${url.protocol}//${host}`) ||
    ((!origin || origin === "null") && request.headers.get("sec-fetch-site") === "same-origin");

  if (!sameOrigin) return reply(403, failed);
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return reply(415, failed);
  }
  if (Number(request.headers.get("content-length")) > maxRequestBytes) {
    return reply(413, "Keep your question under 2,000 characters.");
  }

  const raw = await request.text().catch(() => "");
  if (Buffer.byteLength(raw) > maxRequestBytes) {
    return reply(413, "Keep your question under 2,000 characters.");
  }

  let fields: Record<string, unknown>;
  try {
    fields = JSON.parse(raw);
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) return reply(400, failed);
  } catch {
    return reply(400, failed);
  }

  // Discard automated submissions that fill the field hidden from visitors.
  if (fields.website) return reply(200);
  const email = typeof fields.email === "string" ? normalizeInvitationEmail(fields.email) : null;
  const question = typeof fields.question === "string" ? fields.question.trim() : "";
  const submission = fields.submission;
  if (!email) return reply(400, "Enter a valid email address.");
  if (!question || question.length > 2000) return reply(400, "Enter a question of 1 to 2,000 characters.");
  if (typeof submission !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submission)) {
    return reply(400, failed);
  }

  try {
    const sender = getEmailSender();
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey || !sender) return reply(503, failed);

    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `ravoge-contact/${submission}`,
      },
      body: JSON.stringify({
        from: sender.fromHeader,
        to: [inbox],
        reply_to: sender.replyToAddress,
        subject: "New message from Ravoge.com",
        text: `Visitor email: ${email}\n\n${question}`,
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const payload = await response.json().catch(() => null);
    if (response.ok && typeof payload?.id === "string" && payload.id.trim()) return reply(200);
    console.error("[Ravoge contact] Email not confirmed", { status: response.status });
    return reply(502, failed);
  } catch {
    console.error("[Ravoge contact] Email unavailable");
    return reply(503, failed);
  }
}
