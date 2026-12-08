import type { Page } from "@playwright/test";

export async function acceptClientSignupAgreements(page: Page) {
  await page.getByRole("checkbox", { name: /electronically sign the Workout Waiver/ }).check();
  await page.getByRole("checkbox", { name: /Client Privacy Notice and agree/ }).check();
  await page.getByRole("button", { name: "Continue to account setup" }).click();
}
