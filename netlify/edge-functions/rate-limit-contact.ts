export const config = {
  path: "/api/contact",
  rateLimit: {
    windowLimit: 8,
    windowSize: 60,
    aggregateBy: ["ip", "domain"],
  },
};

// Keep the email handler in the Next.js app.
export default async function rateLimitContact(_request: Request, context: { next(): Promise<Response> }) {
  return context.next();
}
