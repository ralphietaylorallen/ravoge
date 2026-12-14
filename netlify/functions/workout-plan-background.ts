export const config = { background: true };

export default async function handler(request: Request, context?: { site: { id: string }; deploy: { context: string } }) {
  if (request.method !== "POST" || context?.site.id !== "c1bf03e6-2657-40fe-9584-f265ab9c2b94") return;
  const authorization = request.headers.get("authorization");
  if (!authorization || !/^Bearer [\w.-]{20,12000}$/i.test(authorization)) return;
  const payload: unknown = await request.json().catch(() => null);
  if (!payload || typeof payload !== "object" || !("batchId" in payload) || !("organizationId" in payload)) return;
  const safeUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (typeof payload.batchId !== "string" || !safeUuid.test(payload.batchId)
    || typeof payload.organizationId !== "string" || !safeUuid.test(payload.organizationId)) return;
  const previewOrigin = new URL(request.url).origin;
  const origin = context.deploy.context === "production" ? "https://ravoge.com"
    : /^https:\/\/deploy-preview-\d+--ravoge\.netlify\.app$/.test(previewOrigin) ? previewOrigin : null;
  if (!origin) return;
  for (let step = 0; step < 12; step++) {
    const response = await fetch(`${origin}/api/workers/workout-plan`, {
      method: "POST", headers: { Authorization: authorization, "Content-Type": "application/json" },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(66_000), redirect: "error",
    });
    if (response.status >= 500) throw new Error("Workout batch worker was interrupted.");
    if (!response.ok || !(await response.json()).more) break;
  }
}
