import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { POST } from "../../app/api/contact/route.ts";

test("contact validates the sender and sends the question only to the Ravoge inbox", async (context) => {
  const variables = ["RESEND_API_KEY", "RAVOGE_EMAIL_FROM", "RAVOGE_EMAIL_REPLY_TO"];
  const before = variables.map(key => process.env[key]);
  Object.assign(process.env, {
    RESEND_API_KEY: "test-only",
    RAVOGE_EMAIL_FROM: "Ravoge <hello@ravoge.com>",
    RAVOGE_EMAIL_REPLY_TO: "hello@ravoge.com",
  });
  const submission = randomUUID();
  const body = { email: "Coach@example.com", question: "How do I get started?", submission };
  const request = (fields: unknown, origin = "https://ravoge.com") => new Request("https://ravoge.com/api/contact", {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify(fields),
  });
  let confirmed = true;
  const mockFetch: typeof fetch = async () =>
    confirmed ? Response.json({ id: "fake-email-id" }) : Response.json({ unexpected: true });
  const send = context.mock.method(globalThis, "fetch", mockFetch);
  context.mock.method(console, "error", () => {});
  try {
    assert.equal((await POST(request(body, "https://example.com"))).status, 403);
    assert.equal((await POST(request({ ...body, email: "invalid" }))).status, 400);
    assert.equal((await POST(request({ ...body, question: " " }))).status, 400);
    assert.equal((await POST(request({ ...body, question: "x".repeat(2001) }))).status, 400);
    assert.equal((await POST(request({ ...body, website: "autofill" }))).status, 200);
    assert.equal(send.mock.callCount(), 0);

    const accepted = await POST(request({ ...body, to: "other@example.com" }));
    assert.deepEqual(await accepted.json(), { sent: true });
    assert.equal(accepted.status, 200);
    const [url, options] = send.mock.calls[0].arguments;
    assert.equal(url, "https://api.resend.com/emails");
    assert.ok(options);
    assert.equal(new Headers(options.headers).get("Idempotency-Key"), `ravoge-contact/${submission}`);
    assert.deepEqual(JSON.parse(String(options.body)), {
      from: "Ravoge <hello@ravoge.com>",
      to: ["hello@ravoge.com"],
      reply_to: "hello@ravoge.com",
      subject: "New message from Ravoge.com",
      text: "Visitor email: coach@example.com\n\nHow do I get started?",
    });

    confirmed = false;
    assert.equal((await POST(request(body))).status, 502);
    delete process.env.RESEND_API_KEY;
    assert.equal((await POST(request(body))).status, 503);
    assert.equal(send.mock.callCount(), 2);
  } finally {
    variables.forEach((key, index) => {
      const value = before[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  }
});
