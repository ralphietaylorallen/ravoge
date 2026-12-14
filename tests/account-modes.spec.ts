import { test, expect, type Page } from "@playwright/test";
import { acceptClientSignupAgreements } from "./helpers/client-agreements";
test.use({ trace: "off" });

test("one Coach identity creates Client access, switches views and keeps single-role boundaries", async ({ page, browser }, info) => {
  test.skip(process.env.RAVOGE_ACCESS_MODES_QA !== "yes" || process.env.SUPABASE_DB_TARGET !== "local" || info.project.name !== "desktop", "Isolated CI fixtures only");
  test.setTimeout(120000);
  const users = JSON.parse(process.env.BETA_QA_USERS!) as {id:string;email:string;password:string;role:string}[];
  const coach = users.find(u => u.role === "coach")!;
  const client = users.find(u => u.role === "client")!;
  const owner = users.find(u => u.role === "owner")!;
  async function login(p: Page, user: typeof coach) {
    await p.goto("/login");
    await p.getByLabel("Email", {exact:true}).fill(user.email);
    await p.getByLabel("Password", {exact:true}).fill(user.password);
    await p.getByRole("button", {name:"Login",exact:true}).click();
  }
  await login(page, coach); await expect(page).toHaveURL(/\/coach$/);
  await page.getByRole("navigation", { name: "coach navigation" }).getByText("More", { exact: true }).click();
  await page.getByRole("link", {name:"Switch view",exact:true}).click();
  await page.getByRole("button", {name:"Create my Client profile"}).click();
  await acceptClientSignupAgreements(page);
  await expect(page).toHaveURL(/\/client\/welcome$/);
  await expect(page.getByText(/Your gym will assign a Coach/)).toBeVisible();
  await page.getByRole("link", {name:"Open Client App",exact:true}).click();
  await expect(page).toHaveURL(/\/client$/);
  await page.getByRole("link", {name:"Switch view",exact:true}).click();
  await expect(page.getByRole("button",{name:"Create my Client profile"})).toHaveCount(0);
  await page.getByRole("button",{name:"Open Coach view"}).click();
  await expect(page).toHaveURL(/\/coach$/);
  await page.getByRole("navigation", { name: "coach navigation" }).getByText("More", { exact: true }).click();
  await page.getByRole("button",{name:"Log out",exact:true}).click();
  await login(page, coach); await expect(page).toHaveURL(/\/access$/);
  for (const width of [390,820,1440]) {
    await page.setViewportSize({width,height:1000});
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByRole("button",{name:"Open Client view"})).toBeVisible();
  }
  await page.getByRole("button",{name:"Open Client view"}).focus();
  await page.keyboard.press("Enter"); await expect(page).toHaveURL(/\/client$/);

  const context = await browser.newContext(); const single = await context.newPage();
  await login(single,client);
  await expect(single.getByRole("heading", { name: "Review and sign" })).toBeVisible();
  await single.goto("/launch");
  await expect(single.getByRole("heading", { name: "Review and sign" })).toBeVisible();
  await single.goto("/client/profile");
  await expect(single.getByRole("heading", { name: "Review and sign" })).toBeVisible();
  const waiver = single.getByRole("checkbox", { name: /electronically sign the Workout Waiver/ });
  const privacy = single.getByRole("checkbox", { name: /Client Privacy Notice and agree/ });
  await expect(waiver).not.toBeChecked();
  await expect(privacy).not.toBeChecked();
  await expect(single.getByText(/you may be waiving your legal right to a jury trial/i)).toBeVisible();
  await expect(single.getByRole("navigation", { name: "client navigation" })).toHaveCount(0);
  for (const width of [390, 820, 1440]) {
    await single.setViewportSize({ width, height: 900 });
    expect(await single.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await waiver.focus();
  await waiver.press("Space");
  await single.getByRole("button", { name: "Sign and continue" }).click();
  await expect(single.getByRole("heading", { name: "Review and sign" })).toBeVisible();
  await acceptClientSignupAgreements(single);
  await expect(single).toHaveURL(/\/client$/);
  await single.goto("/launch");
  await expect(single).toHaveURL(/\/client$/);
  await single.goto("/coach"); await expect(single).toHaveURL(/\/client$/);
  await single.getByRole("link",{name:"Switch view",exact:true}).click();
  await expect(single.getByRole("button",{name:/Coach approval required/})).toBeDisabled();
  await expect(single.getByRole("button",{name:"Create my Client profile"})).toHaveCount(0);
  await single.getByRole("button",{name:"Log out",exact:true}).click();
  await login(single,owner); await expect(single).toHaveURL(/\/owner$/);
  await single.getByRole("link",{name:"Team",exact:true}).click();
  await expect(single.getByRole("heading",{name:"Team",exact:true})).toBeVisible();
  await context.close();

  const betaCoach = users.filter(user => user.role === "coach")[1];
  await page.getByRole("button",{name:"Log out",exact:true}).click();
  await login(page, betaCoach);
  await expect(page).toHaveURL(/\/access$/);
  const testClient = page.getByRole("button", { name: /Open Client view/ });
  await expect(testClient).toContainText("Test Client 2");
  for (const width of [390, 820, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(testClient).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await testClient.focus();
  await page.keyboard.press("Enter");
  await acceptClientSignupAgreements(page);
  await expect(page).toHaveURL(/\/client$/);
  await page.goto("/client/profile");
  await expect(page.getByRole("heading", { name: "Test Client 2" })).toBeVisible();
  await expect(page.getByText("82/100", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Switch view", exact: true }).click();
  await page.getByRole("button", { name: "Open Coach view" }).click();
  await expect(page).toHaveURL(/\/coach$/);

  const newContext = await browser.newContext();
  const newClient = await newContext.newPage();
  await newClient.goto("/signup/client");
  await expect(newClient.getByRole("checkbox")).toHaveCount(0);
  await newClient.getByLabel("Full name").fill("New Client Signing QA");
  await newClient.getByLabel("Email", { exact: true }).fill(process.env.BETA_QA_NEW_CLIENT_EMAIL!);
  await newClient.getByLabel("Password", { exact: true }).fill(client.password);
  await newClient.getByLabel("Confirm password").fill(client.password);
  await newClient.getByRole("button", { name: "Create account" }).click();
  await expect(newClient.getByRole("heading", { name: "Review and sign" })).toBeVisible();
  await expect(newClient.getByRole("checkbox")).toHaveCount(2);
  await newClient.goto("/launch");
  await expect(newClient.getByRole("heading", { name: "Review and sign" })).toBeVisible();
  await acceptClientSignupAgreements(newClient);
  await expect(newClient).toHaveURL(/\/client\/onboarding$/);
  await newContext.close();
});
