import { expect, test } from "@playwright/test";
import { acceptClientSignupAgreements } from "./helpers/client-agreements";

test("homepage Login routes to the UI-only login page", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Login" }).click();

  await expect(page).toHaveURL(/\/login$/);
  await expect(
    page.getByRole("heading", { name: "Welcome back" }),
  ).toBeVisible();
});

test("login Sign up routes to account type selection", async ({ page }) => {
  await page.goto("/login");
  await page
    .getByRole("link", { name: /Don’t have an account\? Sign up/i })
    .click();

  await expect(page).toHaveURL(/\/signup$/);
  await expect(
    page.getByRole("heading", { name: "Build what’s next" }),
  ).toBeVisible();
});

for (const accountType of [
  { field: "Gym name", name: "Gym Owner", path: "/signup/owner" },
  { field: null, name: "Coach", path: "/signup/coach" },
  { field: null, name: "Client", path: "/signup/client" },
] as const) {
  test(`${accountType.name} selection routes to its secure signup form`, async ({
    context,
    page,
  }) => {
    await page.goto("/signup");
    const option = page
      .getByRole("link")
      .filter({
        has: page.getByRole("heading", {
          name: accountType.name,
          exact: true,
        }),
      });
    await option.click();

    await expect(page).toHaveURL(new RegExp(`${accountType.path}$`));
    await expect(
      page.getByRole("heading", { name: accountType.name, exact: true }),
    ).toBeVisible();
    if (accountType.name === "Client") {
      const waiver = page.getByRole("checkbox", { name: /electronically sign the Workout Waiver/ });
      const privacy = page.getByRole("checkbox", { name: /Client Privacy Notice and agree/ });
      const next = page.getByRole("button", { name: "Continue to account setup" });
      await expect(waiver).not.toBeChecked();
      await expect(privacy).not.toBeChecked();
      await expect(page.getByLabel("Full name")).toHaveCount(0);
      await next.click();
      await expect(page.getByLabel("Full name")).toHaveCount(0);
      await waiver.check();
      await next.click();
      await expect(page.getByLabel("Full name")).toHaveCount(0);
      await acceptClientSignupAgreements(page);
      await expect(page.getByLabel("Full name")).toBeFocused();
    }
    await expect(page.getByLabel("Full name")).toBeVisible();
    if (accountType.field) await expect(page.getByLabel(accountType.field)).toBeVisible();
    await expect(page.getByLabel("Invitation code")).toHaveCount(0);
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toBeVisible();

    const browserState = await page.evaluate(() => ({
      localStorage: localStorage.length,
      sessionStorage: sessionStorage.length,
    }));
    expect(browserState).toEqual({ localStorage: 0, sessionStorage: 0 });
    expect(await context.cookies()).toEqual([]);
  });
}

test("role signup Back action returns to account type selection", async ({
  page,
}) => {
  await page.goto("/signup/owner");
  await page.getByRole("link", { name: "Back" }).click();

  await expect(page).toHaveURL(/\/signup$/);
  await expect(
    page.getByRole("heading", { name: "Build what’s next" }),
  ).toBeVisible();
});

test("rejected login remains on login and grants no access", async ({
  context,
  page,
}) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("coach@example.com");
  await page.getByLabel("Password").fill("NotARealPassword123!");
  const submit = page.getByRole("button", { name: "Login" });
  await expect(page.locator("form").filter({ has: submit })).toHaveAttribute("action", "/auth/login");
  const response = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/auth/login" && response.request().method() === "POST",
  );
  await submit.click();
  expect((await response).status()).toBe(401);

  await expect(page).toHaveURL(/\/login$/);
  await expect(
    page.getByText(/Email or password was not accepted/i),
  ).toBeVisible();
  expect(await context.cookies()).toEqual([]);
  expect(
    await page.evaluate(() => ({
      localStorage: localStorage.length,
      sessionStorage: sessionStorage.length,
    })),
  ).toEqual({ localStorage: 0, sessionStorage: 0 });
});

test("forgot password navigation opens the recovery request", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page).toHaveURL(/\/reset-password$/);
  await expect(page.getByRole("heading", { name: "Reset password" })).toBeVisible();
});

for (const route of [
  "/owner",
  "/owner/team",
  "/owner/equipment",
  "/owner/training-library",
  "/owner/clients",
  "/owner/apps",
  "/coach",
  "/client",
]) {
  test(`${route} redirects unauthenticated visitors to login`, async ({ page }) => {
    await page.goto(route);
    const roleRoot = route.split("/")[1];
    await expect(page).toHaveURL(
      new RegExp(`/login\\?next=\\/${roleRoot}$`),
    );
  });
}

test("an invitation token is never rendered as a visible form field", async ({ context, page }) => {
  const invite = "abcdefghijklmnopqrstuvwxyzABCDEFGH1234567890";
  await page.goto(`/signup/coach?invite=${invite}`);
  await expect(page.getByLabel("Invitation code")).toHaveCount(0);
  await expect(page.getByText(/This enrollment is invalid/i)).toBeVisible();
  expect(await context.cookies()).toEqual([]);
});

test("an invalid owner invitation fails cleanly without exposing its token", async ({ context, page }) => {
  const invite = "abcdefghijklmnopqrstuvwxyzABCDEFGH1234567890";
  await page.goto(`/signup/owner?invite=${invite}`);

  await expect(page.getByLabel("Invitation code")).toHaveCount(0);
  await expect(page.getByLabel("Gym name")).toHaveCount(0);
  await expect(page.getByText(/This enrollment is invalid/i)).toBeVisible();
  expect(await context.cookies()).toEqual([]);
});

test("an invalid invitation hint does not crash a signup route", async ({ page }) => {
  await page.goto("/signup/owner?invite=invalid");

  await expect(
    page.getByRole("heading", { name: "Gym Owner", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Invitation code")).toHaveCount(0);
  await expect(page.getByLabel("Gym name")).toHaveCount(0);
  await expect(page.getByText(/This enrollment is invalid/i)).toBeVisible();
});

test("Owner setup recovery requires an authenticated account", async ({ page }) => {
  await page.goto("/signup/owner/recover");
  await expect(page).toHaveURL(/\/login$/);
});

test("entry routes have no horizontal overflow", async ({ page }) => {
  for (const path of [
    "/login",
    "/signup",
    "/signup/owner",
    "/signup/coach",
    "/signup/client",
  ]) {
    await page.goto(path);
    const overflows = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
    expect(overflows, `${path} should not overflow horizontally`).toBe(false);
  }
});

test("login controls follow a logical keyboard focus order", async ({ page }) => {
  await page.goto("/login");

  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Ravoge home" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Email")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Password")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Login" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("link", { name: "Forgot password?" }),
  ).toBeFocused();
});

test("entry atmosphere respects reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/login");

  const animationNames = await page.locator(".gold-atmosphere *").evaluateAll(
    (elements) =>
      elements.map((element) => getComputedStyle(element).animationName),
  );
  expect(animationNames.every((name) => name === "none")).toBe(true);
});
