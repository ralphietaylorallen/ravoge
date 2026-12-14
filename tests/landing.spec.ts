import { expect, test } from "@playwright/test";

test("the new Ravoge homepage loads its desktop or mobile artwork without horizontal overflow", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: /Better training.*Stronger retention.*A more profitable gym/i })).toBeVisible();

  const landscapeLayout = await page.evaluate(() => matchMedia("(min-width: 1080px)").matches);
  const artwork = landscapeLayout
    ? page.locator("img[src='/images/ravoge-home-desktop.webp']")
    : page.locator("img[src='/images/ravoge-home-mobile.webp']").last();
  await expect(artwork).toBeVisible();
  await artwork.scrollIntoViewIfNeeded();
  await expect.poll(() => artwork.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(landscapeLayout ? 1672 : 480);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("main navigation reaches Features and the founders page", async ({ page }) => {
  await page.goto("/");
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  await expect(navigation.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "/");
  await navigation.getByRole("link", { name: "Features", exact: true }).click();
  await expect(page).toHaveURL(/\/features$/);
  await expect(page.getByRole("heading", { name: "Features", exact: true })).toBeVisible();
  await page.goto("/");

  for (const link of await page.getByRole("link", { name: "Request a Demo", exact: true }).all()) {
    await expect(link).toHaveAttribute("href", "mailto:hello@ravoge.com?subject=Ravoge%20demo%20request");
  }
  await expect(page.getByRole("link", { name: "Request a Demo", exact: true }).last()).toBeVisible();

  await navigation.getByRole("link", { name: "About Us", exact: true }).click();
  await expect(page).toHaveURL(/\/about$/);
  await expect(page.getByRole("heading", { name: "The Founders" })).toBeVisible();
  for (const name of ["Dane Fletcher", "Ralphie"]) {
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect.poll(() => page.getByRole("img", { name, exact: true }).evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(480);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await navigation.getByRole("link", { name: "Features", exact: true }).click();
  await expect(page).toHaveURL(/\/features$/);
});

test("the Features board opens each role’s screenshot and links back", async ({ page }) => {
  await page.goto("/features");
  for (const [name, screen] of [["Owner", "Owner dashboard"], ["Coach", "Coach Today"], ["Client", "Client Profile"]]) {
    const tile = page.getByRole("link", { name, exact: true });
    await tile.focus();
    await expect(tile).toBeFocused();
    await page.keyboard.press("Enter");
    const role = name.toLowerCase();
    await expect(page).toHaveURL(new RegExp(`/features/${role}$`));
    await expect(page.getByRole("heading", { name, level: 1, exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: `Open full-size ${screen} screenshot` })).toHaveAttribute(
      "href", `/images/features/${role}-dashboard.webp`,
    );
    await expect.poll(() => page.locator("figure img").evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(100);
    await expect(page.getByText(`${screen} · Demo data`)).toBeVisible();
    if (role === "owner") await expect(page.getByText("Illustrative weekly totals")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.getByRole("link", { name: "All features" }).click();
    await expect(page).toHaveURL(/\/features$/);
  }
  expect((await page.goto("/features/unknown"))?.status()).toBe(404);
});

test("Contact opens a dismissible form and keeps the question when sending fails", async ({ page }) => {
  const submissions: { email: string; question: string; submission: string }[] = [];
  await page.route("**/api/contact", async route => {
    submissions.push(route.request().postDataJSON());
    await route.fulfill(submissions.length === 1
      ? { status: 503, json: { error: "Try again." } }
      : { status: 200, json: { sent: true } });
  });
  await page.goto("/");
  const contact = page.getByRole("link", { name: "Contact", exact: true });
  await contact.click();
  const dialog = page.getByRole("dialog", { name: "Contact Ravoge" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(contact).toBeFocused();

  await contact.click();
  const question = "Can I manage programs across two gyms?";
  await dialog.getByLabel("Your email").fill("coach@example.com");
  await dialog.getByLabel("Your question").fill(question);
  await dialog.getByRole("button", { name: "Send message" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(/Try again/);
  await expect(dialog.getByLabel("Your question")).toHaveValue(question);
  await dialog.getByRole("button", { name: "Send message" }).click();
  await expect(dialog.getByRole("status")).toHaveText(/Message sent/);
  expect(submissions).toHaveLength(2);
  expect(submissions[0]).toMatchObject({ email: "coach@example.com", question });
  expect(submissions[0].submission).toBe(submissions[1].submission);

  await dialog.getByRole("button", { name: "Close contact form" }).click();
  await page.goto("/about");
  await page.getByRole("link", { name: "Contact", exact: true }).click();
  await expect(dialog.getByLabel("Your email")).toBeVisible();
});

test("desktop and mobile users can reach login with the keyboard", async ({ page }) => {
  await page.goto("/");
  const login = page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Log in", exact: true });
  await expect(login).toBeVisible();
  for (let step = 0; step < 10 && !(await login.evaluate(element => document.activeElement === element)); step++) {
    await page.keyboard.press("Tab");
  }
  await expect(login).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/login$/);
});

test("coach and client fundamentals remain protected", async ({ page }) => {
  for (const route of ["/coach", "/client"]) {
    await page.goto(route);
    await expect(page).toHaveURL(new RegExp(`/login\\?next=\\/${route.slice(1)}$`));
  }
});
