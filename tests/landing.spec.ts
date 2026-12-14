import { expect, test } from "@playwright/test";

test("the new Ravoge homepage loads its desktop or mobile artwork without horizontal overflow", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: /Better training.*Stronger retention.*A more profitable gym/i })).toBeVisible();

  const landscapeLayout = await page.evaluate(() => matchMedia("(min-width: 1080px)").matches);
  const artwork = page.locator("img[src='/images/ravoge-home-desktop.webp']").nth(landscapeLayout ? 0 : 2);
  await expect(artwork).toBeVisible();
  await artwork.scrollIntoViewIfNeeded();
  await expect.poll(() => artwork.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1672);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("main navigation reaches the homepage sections, and both demo links address Ravoge", async ({ page }) => {
  await page.goto("/");
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  await expect(navigation.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "/");

  for (const [label, id] of [["About Us", "about"], ["Features", "features"], ["Contact", "contact"]]) {
    await navigation.getByRole("link", { name: label, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`#${id}$`));
    await expect(page.locator(`#${id}`)).toBeInViewport();
  }
  await expect(page.getByRole("link", { name: "hello@ravoge.com" })).toHaveAttribute("href", "mailto:hello@ravoge.com");
  for (const link of await page.getByRole("link", { name: "Request a Demo", exact: true }).all()) {
    await expect(link).toHaveAttribute("href", "mailto:hello@ravoge.com?subject=Ravoge%20demo%20request");
  }
  await expect(page.getByRole("link", { name: "Request a Demo", exact: true })).toHaveCount(2);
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
