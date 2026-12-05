import { expect, type Page } from "@playwright/test";

const ADMIN = { email: "director@demo.adalinschoolhub.ng", password: "Demo2026!" };

/**
 * Signs a new school up through the public form, checks it lands on the waiting screen, has the
 * Adalin team verify it in the admin console (a separate browser session), then opens the new
 * school's dashboard as its owner. Returns the school's slug.
 */
export async function signUpSchool(page: Page, s: { schoolName: string; name: string; email: string; password: string }, opts: { verify?: boolean } = {}) {
  await page.goto("/signup");
  await page.getByLabel("School name").fill(s.schoolName);
  await page.getByLabel("Town or area").fill("Lekki");
  await page.getByLabel("State").selectOption("Lagos");
  await page.getByLabel("Number of students").selectOption("150 to 300");
  await page.getByLabel("Your full name").fill(s.name);
  await page.getByLabel("Your role at the school").selectOption("Proprietor / owner");
  await page.getByLabel("Phone number").fill("0803 123 4567");
  await page.getByLabel("Email").fill(s.email);
  await page.getByLabel("Password", { exact: true }).fill(s.password);
  await page.getByLabel("Confirm password").fill(s.password);
  await page.getByRole("checkbox", { name: /accepts the terms/ }).check();
  await page.getByRole("button", { name: "Create school" }).click();
  await expect(page).toHaveURL(/\/pending\//, { timeout: 45_000 });
  await expect(page.getByRole("heading", { name: /We're confirming/ })).toBeVisible();
  const slug = new URL(page.url()).pathname.split("/")[2];
  if (opts.verify === false) return slug;

  // Until verified, the dashboard sends the owner back to the waiting screen.
  await page.goto(`/s/${slug}`);
  await expect(page).toHaveURL(new RegExp(`/pending/${slug}`));

  const browser = page.context().browser()!;
  const team = await browser.newContext({ baseURL: new URL(page.url()).origin });
  const admin = await team.newPage();
  await admin.goto("/login");
  await admin.getByLabel("Email").fill(ADMIN.email);
  await admin.getByLabel("Password").fill(ADMIN.password);
  await admin.getByRole("button", { name: "Log in" }).click();
  await expect(admin).toHaveURL(/\/s\//, { timeout: 60_000 });
  await admin.goto(`/admin/verify?q=${encodeURIComponent(s.schoolName)}`);
  const row = admin.getByRole("row").filter({ hasText: s.schoolName });
  await row.getByRole("button", { name: "Verify" }).click();
  await admin.getByRole("dialog").getByRole("button", { name: "Verify school" }).click();
  await expect(row).toBeHidden({ timeout: 30_000 });
  await team.close();

  await page.goto(`/s/${slug}?welcome=1`);
  await expect(page).toHaveURL(new RegExp(`/s/${slug}\\?welcome=1`));
  return slug;
}
