/*
 * Captures the screens for the "A School Day with SchoolHub" motion-design story: a sharp still for
 * every scene and a short clip wherever something moves (a tap, a toggle, a tick). Runs against the
 * demo server (scripts/demo-server.ts), never the live site.
 *
 *   npx tsx scripts/demo-video/school-day.mts            every scene
 *   npx tsx scripts/demo-video/school-day.mts 02 09      only these
 *
 * Writes to ~/Downloads/SchoolHub-School-Day: NN-name.png (stills, 2x/3x) and NN-name.mp4 (clips).
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { ACCOUNTS, BASE, S } from "./kit";

const OUT = path.join(homedir(), "Downloads", "SchoolHub-School-Day");
const TMP = path.join(".data", "school-day");
const NEW = path.join(OUT, "new-features");
mkdirSync(OUT, { recursive: true });
mkdirSync(TMP, { recursive: true });
mkdirSync(NEW, { recursive: true });
const CUTS = path.join(TMP, "cuts.json");
const cuts: Record<string, { raw: string; start: number; end: number }> = existsSync(CUTS) ? JSON.parse(readFileSync(CUTS, "utf8")) : {};
if (process.argv.includes("--convert")) {
  convert();
  process.exit(0);
}

type Kind = "phone" | "desktop";
/** The story time each scene happens at, so on-screen clocks match the script (the browser clock is pinned to it). */
const AT: Record<string, string> = { "01": "07:24", "02": "08:00", "03": "08:02", "04": "08:30", "05": "10:00", "06": "10:15", "07": "11:40", "08": "12:30", "09": "13:00", "10": "14:00", "11": "14:05", "12": "15:00", "13": "18:00", "15": "10:00", "16": "10:00", "17": "10:00", "18": "10:00", "19": "10:00", "20": "10:00", "21": "10:00", "22": "10:00" };
let scene = "01";
const SIZE = { phone: { width: 412, height: 915 }, desktop: { width: 1440, height: 900 } };
const SCALE = { phone: 3, desktop: 2 };

const browser: Browser = await chromium.launch();
const states = new Map<string, string>();

/** Signs a demo person in once, off camera, and keeps the session for every capture. */
async function signedIn(who: string, kind: Kind) {
  const key = `${who}-${kind}`;
  if (!states.has(key)) {
    const ctx = await browser.newContext({ baseURL: BASE, viewport: SIZE[kind] });
    const page = await ctx.newPage();
    page.setDefaultTimeout(30_000);
    await ACCOUNTS[who](page);
    const file = path.join(TMP, `${key}.json`);
    await ctx.storageState({ path: file });
    await ctx.close();
    states.set(key, file);
  }
  return states.get(key)!;
}

async function open(who: string, kind: Kind, video: boolean): Promise<{ ctx: BrowserContext; page: Page; t0: number }> {
  const storageState = await signedIn(who, kind);
  const v = SIZE[kind];
  const ctx = await browser.newContext({
    baseURL: BASE,
    storageState,
    viewport: v,
    deviceScaleFactor: video ? 2 : SCALE[kind],
    isMobile: kind === "phone",
    hasTouch: kind === "phone",
    ...(video ? { recordVideo: { dir: TMP, size: { width: v.width * 2, height: v.height * 2 } } } : {}),
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30_000);
  await page.clock.setFixedTime(new Date(`2026-12-15T${AT[scene] ?? "07:24"}:00+01:00`));
  return { ctx, page, t0: Date.now() };
}

const settle = (page: Page, ms = 900) => page.waitForLoadState("networkidle").catch(() => {}).then(() => page.waitForTimeout(ms));

async function still(name: string, who: string, kind: Kind, fn: (page: Page) => Promise<void>) {
  const { ctx, page } = await open(who, kind, false);
  try {
    await fn(page);
    await settle(page, 600);
    await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  } finally {
    await ctx.close();
  }
}

/** Records fn; `mark()` sets where the clip starts, and it ends when fn returns (plus a beat). */
async function clip(name: string, who: string, kind: Kind, fn: (page: Page, mark: () => void) => Promise<void>) {
  const { ctx, page, t0 } = await open(who, kind, true);
  let start = 0;
  let end = 0;
  try {
    await fn(page, () => (start = (Date.now() - t0) / 1000));
    await page.waitForTimeout(1200);
    end = (Date.now() - t0) / 1000;
    await page.screenshot({ path: path.join(OUT, `${name}-end.png`) });
  } finally {
    const video = page.video()!;
    await ctx.close();
    const raw = path.join(TMP, `${name}.webm`);
    await video.saveAs(raw);
    await video.delete();
    cuts[name] = { raw, start: Math.max(0, start - 0.3), end };
    writeFileSync(CUTS, JSON.stringify(cuts, null, 1));
  }
}

/** Turns each raw recording into a trimmed MP4 (needs ffmpeg). Run alone with `--convert`. */
function convert() {
  for (const [name, c] of Object.entries(cuts)) {
    if (!existsSync(c.raw)) continue;
    const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(c.start), "-to", String(c.end), "-i", c.raw, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-r", "30", "-an", path.join(OUT, `${name}.mp4`)]);
    if (r.status || r.error) {
      console.log(`${name}: not converted (${r.error ? "no ffmpeg" : r.stderr})`);
      continue;
    }
    rmSync(c.raw, { force: true });
    console.log(`${name}.mp4 written`);
  }
}

const capture: Record<string, () => Promise<void>> = {
  "01": async () => {
    await clip("01-clock-in", "teacher", "phone", async (p, mark) => {
      await p.goto(S);
      const btn = p.getByRole("button", { name: /^Clock in/ }).first();
      await btn.scrollIntoViewIfNeeded();
      await settle(p);
      mark();
      await p.waitForTimeout(900);
      await btn.click();
      await p.getByRole("button", { name: /^Clock out/ }).first().waitFor();
      await p.waitForTimeout(1500);
    });
    await still("01-clocked-in", "teacher", "phone", async (p) => {
      await p.goto(S);
      await p.getByRole("button", { name: /^Clock out/ }).first().scrollIntoViewIfNeeded();
    });
  },
  "02": async () => {
    await clip("02-register", "teacher", "phone", async (p, mark) => {
      await p.goto(`${S}/attendance`);
      await p.getByRole("link", { name: /Take register|View or edit register/ }).first().click();
      await p.getByRole("radiogroup").first().waitFor();
      await settle(p);
      const groups = p.getByRole("radiogroup");
      const names = await groups.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")!.replace("Attendance for ", "")));
      const row = (n: string) => p.getByRole("radiogroup", { name: `Attendance for ${n}` });
      await row(names[1]).scrollIntoViewIfNeeded();
      mark();
      await p.waitForTimeout(800);
      await row(names[1]).getByRole("radio", { name: "Absent" }).click();
      await p.waitForTimeout(900);
      await row(names[2]).getByRole("radio", { name: "Late" }).click();
      await p.waitForTimeout(900);
      const save = p.getByRole("button", { name: /^Save register/ });
      await save.scrollIntoViewIfNeeded();
      await p.waitForTimeout(600);
      await save.click();
      await p.waitForTimeout(2000);
    });
  },
  "03": async () => {
    await still("03-parent-absence-alert", "parent", "phone", async (p) => {
      await p.goto("/p/notifications");
    });
    await still("03-parent-home", "parent", "phone", async (p) => {
      await p.goto("/p");
    });
  },
  "04": async () => {
    await still("04-teacher-timetable", "maths", "desktop", async (p) => {
      await p.goto(`${S}/timetable`);
    });
    await still("04-lesson-notes", "maths", "desktop", async (p) => {
      await p.goto(`${S}/lesson-notes?view=mine`);
    });
  },
  "05": async () => {
    await clip("05-set-homework", "maths", "desktop", async (p, mark) => {
      const dialog = p.getByRole("dialog");
      await p.goto(`${S}/assignments`);
      await settle(p);
      mark();
      await p.getByRole("button", { name: "New assignment" }).click();
      await dialog.getByLabel("Class", { exact: true }).selectOption({ label: "JSS 1 Gold" });
      const subject = dialog.getByLabel("Subject", { exact: true });
      if (await subject.isEnabled()) await subject.selectOption({ label: "Mathematics" });
      await dialog.getByLabel("Title").pressSequentially("Fractions: exercise 4B", { delay: 45 });
      await dialog.getByLabel("Instructions").pressSequentially("Do questions 1 to 10 on page 42. Show your working.", { delay: 30 });
      await p.waitForTimeout(700);
      await dialog.getByRole("button", { name: "Set assignment" }).click();
      await dialog.waitFor({ state: "hidden" });
      await p.waitForTimeout(1200);
    });
  },
  "06": async () => {
    await clip("06-cbt-test", "student", "phone", async (p, mark) => {
      await p.goto("/learn/exams");
      await p.getByRole("link", { name: /Second CA test/ }).first().click();
      await p.getByRole("button", { name: /Start the exam|Continue the exam/ }).click();
      await p.waitForURL(/\/exam\//);
      await settle(p);
      mark();
      for (let i = 0; i < 3; i++) {
        const opts = p.locator("[aria-label$=' options']:visible").first();
        if (await opts.count()) await opts.getByRole("radio").nth(i % 3).click();
        await p.waitForTimeout(900);
        const next = p.getByRole("button", { name: /^Next/ });
        if (!(await next.count())) break;
        await next.click();
        await p.waitForTimeout(700);
      }
    });
  },
  "07": async () => {
    await still("07-sick-bay-visit", "nurse", "desktop", async (p) => {
      const dialog = p.getByRole("dialog");
      await p.goto(`${S}/sick-bay`);
      await p.getByRole("button", { name: "New visit" }).click();
      await dialog.getByLabel("Student").pressSequentially("Oluwaseun");
      await dialog.getByRole("option", { name: /Oluwaseun Lawal/ }).first().click();
      await dialog.getByLabel("What's wrong?").fill("Headache and fever");
      await dialog.getByLabel("Temperature (°C)").fill("38.4");
    });
    await still("07-sick-bay", "nurse", "desktop", async (p) => {
      await p.goto(`${S}/sick-bay`);
    });
  },
  "08": async () => {
    await clip("08-ask-kola", "maths", "desktop", async (p, mark) => {
      await p.goto(`${S}/results`);
      await settle(p);
      mark();
      await p.getByRole("button", { name: /^Ask Kola/ }).first().click();
      await p.waitForTimeout(800);
      await p.getByLabel("Your question for Kola").pressSequentially("How do I enter my first CA scores?", { delay: 45 });
      await p.keyboard.press("Enter");
      await p.getByText("Kola is thinking…").waitFor({ state: "hidden", timeout: 90_000 });
      await p.waitForTimeout(2500);
    });
  },
  "09": async () => {
    await clip("09-enter-scores", "maths", "desktop", async (p, mark) => {
      await p.goto(`${S}/results`);
      await p.getByRole("link", { name: "Enter scores" }).first().click();
      await p.waitForURL(/results\/sheet/);
      const cells = p.locator("main table input[aria-label*=' for ']");
      await cells.first().waitFor();
      await settle(p);
      mark();
      for (let i = 0; i < 4; i++) {
        const cell = cells.nth(i * 3);
        await cell.click();
        await cell.fill("");
        await cell.pressSequentially(String(14 + ((i * 3) % 6)), { delay: 120 });
        await p.keyboard.press("Tab");
        await p.waitForTimeout(500);
      }
      await p.waitForTimeout(800);
    });
  },
  "10": async () => {
    await clip("10-parent-pays-fees", "parent", "phone", async (p, mark) => {
      await p.goto("/p");
      await settle(p);
      const pay = p.getByRole("link", { name: /Pay ₦/ }).or(p.getByRole("button", { name: /Pay ₦/ })).first();
      await pay.scrollIntoViewIfNeeded();
      mark();
      await p.waitForTimeout(800);
      await pay.click();
      await p.waitForTimeout(1200);
      const email = p.getByLabel("Your email");
      if ((await email.isVisible().catch(() => false)) && !(await email.inputValue())) await email.pressSequentially("blessing.lawal@example.com", { delay: 30 });
      await p.getByRole("button", { name: /Pay now/ }).click();
      await p.getByRole("button", { name: /Pay ₦/ }).click({ timeout: 30_000 });
      await p.getByText("Payment received, thank you").waitFor({ timeout: 30_000 });
      await p.waitForTimeout(1500);
    });
  },
  "11": async () => {
    await still("11-bursar-payments", "bursar", "desktop", async (p) => {
      await p.goto(`${S}/fees/payments`);
    });
    await still("11-fees-overview", "bursar", "desktop", async (p) => {
      await p.goto(`${S}/fees`);
    });
  },
  "12": async () => {
    await clip("12-bus-register", "transport", "phone", async (p, mark) => {
      await p.goto(`${S}/transport?tab=register`);
      await settle(p);
      const boxes = p.getByRole("checkbox", { checked: false });
      await boxes.first().scrollIntoViewIfNeeded();
      mark();
      for (let i = 0; i < 4 && (await boxes.count()); i++) {
        await boxes.first().click();
        await p.waitForTimeout(600);
      }
      const save = p.getByRole("button", { name: "Save register" });
      await save.scrollIntoViewIfNeeded();
      await save.click();
      await p.waitForTimeout(1500);
    });
    await clip("12-clock-out", "teacher", "phone", async (p, mark) => {
      await p.goto(S);
      const btn = p.getByRole("button", { name: /^Clock out/ }).first();
      await btn.scrollIntoViewIfNeeded();
      await settle(p);
      mark();
      await p.waitForTimeout(900);
      await btn.click();
      await p.waitForTimeout(2000);
    });
  },
  "13": async () => {
    await still("13-proprietor-today", "owner", "desktop", async (p) => {
      await p.goto(S);
    });
    await still("13-student-homework", "student", "phone", async (p) => {
      await p.goto("/learn/assignments");
    });
    await still("13-student-home", "student", "phone", async (p) => {
      await p.goto("/learn");
    });
  },

  // New features (not part of the day's story): saved to new-features/.
  "15": async () => {
    await still("new-features/15-admissions-applicants", "owner", "desktop", async (p) => {
      await p.goto(`${S}/admissions`);
    });
    const { ctx, page: p } = await open("owner", "desktop", false);
    try {
      await p.goto(`${S}/admissions`);
      await settle(p);
      const links = await p.locator(`main a[href*="/admissions/"]`).evaluateAll((as) => [...new Set(as.map((a) => (a as HTMLAnchorElement).getAttribute("href")!))]);
      for (const href of links.filter((h) => /admissions\/[0-9a-f-]{36}$/.test(h)).slice(0, 15)) {
        await p.goto(href);
        await settle(p, 300);
        const offer = p.locator(`a[href$="/offer"]`);
        if (await offer.count()) {
          await p.screenshot({ path: path.join(NEW, "15-admissions-applicant.png") });
          await savePdf(p, (await offer.first().getAttribute("href"))!, "15-admission-offer-letter");
          return;
        }
      }
      throw new Error("no applicant with an offer letter");
    } finally {
      await ctx.close();
    }
  },
  "16": async () => {
    await still("new-features/16-debtors", "bursar", "desktop", async (p) => {
      await p.goto(`${S}/fees/debtors`);
    });
    // Oluwaseun has paid in full, so give his invoice a small charge, then switch the hold on.
    {
      const { ctx, page: p } = await open("bursar", "desktop", false);
      try {
        await p.goto(`${S}/fees/invoices?q=Oluwaseun%20Lawal`);
        await settle(p, 300);
        const inv = await p.locator(`main a[href*="/fees/invoices/"]`).evaluateAll((as) => as.map((a) => a.getAttribute("href")!).find((h) => /invoices\/[0-9a-f-]{36}$/.test(h)));
        if (!inv) throw new Error("no invoice for Oluwaseun");
        await p.goto(inv);
        await settle(p, 300);
        await p.getByRole("button", { name: "Add charge" }).click();
        const d = p.getByRole("dialog");
        await d.getByLabel("Description").fill("Excursion to Badagry");
        await d.getByLabel("Amount (₦)").fill("5000");
        await d.getByRole("button", { name: "Add charge" }).click();
        await d.getByRole("button", { name: "Done" }).click();
      } finally {
        await ctx.close();
      }
    }
    {
      const { ctx, page: p } = await open("owner", "desktop", false);
      try {
        await p.goto(`${S}/settings?tab=payments`);
        await settle(p, 300);
        await p.getByLabel("Hold results until fees are paid").check();
        await p.locator(`form:has([name="withholdResults"]) button[type="submit"]`).click();
        await settle(p);
        await p.getByLabel("Hold results until fees are paid").scrollIntoViewIfNeeded();
        await p.screenshot({ path: path.join(NEW, "16-hold-results-setting.png") });
      } finally {
        await ctx.close();
      }
    }
    await still("new-features/16-results-held-parent", "parent", "phone", async (p) => {
      await p.goto("/p");
      await settle(p, 300);
      await p.getByRole("link", { name: /See Oluwaseun/ }).click();
      await p.waitForURL(/\/p\/children\//);
      await p.goto(`${p.url()}?tab=results`);
    });
    await still("new-features/16-results-held-student", "student", "phone", async (p) => {
      await p.goto("/learn/results");
    });
  },
  "17": async () => {
    const { ctx, page: p } = await open("owner", "desktop", false);
    try {
      await p.goto(`${S}/documents`);
      await settle(p, 300);
      await p.getByRole("button", { name: "Print cards" }).click();
      await p.selectOption("#dp-class", { label: "JSS 1 Gold" });
      await p.getByRole("button", { name: "Make the cards" }).click();
      const pdf = p.getByRole("link", { name: "Open the PDF" });
      await pdf.waitFor({ timeout: 60_000 });
      await p.screenshot({ path: path.join(NEW, "17-id-cards-made.png") });
      await savePdf(p, (await pdf.getAttribute("href"))!, "17-student-id-cards");
      await p.goto(`${S}/documents?tab=issued`);
      await settle(p, 300);
      const verify = (await p.locator("tr, li").filter({ hasText: /ID card/i }).locator(`a[href*="/verify/"]`).first().getAttribute("href"))!;
      await ctx.close();
      await still("new-features/17-id-card-verified", "owner", "phone", async (q) => {
        await q.goto(verify);
      });
    } finally {
      await ctx.close().catch(() => {});
    }
  },
  "18": async () => {
    const { ctx, page: p } = await open("owner", "desktop", false);
    try {
      await p.goto(`${S}/payroll`);
      await settle(p, 300);
      await p.screenshot({ path: path.join(NEW, "18-payroll.png") });
      await p.locator(`main a[href*="/payroll/"]`).first().click();
      await p.waitForURL(/payroll\/[0-9a-f-]{36}/);
      await settle(p, 300);
      await p.screenshot({ path: path.join(NEW, "18-payroll-run.png") });
      await savePdf(p, (await p.locator(`a[href*="/payslips/"]`).first().getAttribute("href"))!, "18-payslip");
    } finally {
      await ctx.close();
    }
  },
  "19": async () => {
    await still("new-features/19-students-at-risk", "owner", "desktop", async (p) => {
      await p.goto(`${S}/analytics?tab=students`);
    });
  },
  "20": async () => {
    await still("new-features/20-bus-route-riders", "transport", "desktop", async (p) => {
      await p.goto(`${S}/transport`);
      await settle(p, 300);
      await p.locator(`a[href*="tab=riders&route="]`).first().click();
      await p.waitForURL(/route=/);
    });
  },
  "21": async () => {
    const photo = await testPaper();
    await still("new-features/21-kola-questions-from-photo", "maths", "desktop", async (p) => {
      await p.goto(`${S}/cbt?tab=bank`);
      await settle(p, 300);
      await p.getByRole("button", { name: "Paste questions" }).click();
      await p.locator(`input[aria-label="Photo of questions"]`).setInputFiles(photo);
      await p.getByText(/AI copied/).first().waitFor({ timeout: 120_000 });
      console.log((await p.locator("textarea").first().inputValue()).replace(/\n+/g, " | "));
    });
    copyFileSync(photo, path.join(NEW, "21-the-test-paper-photo.jpg"));
  },
  "22": async () => {
    const csv = path.resolve(TMP, "our-pupils.csv");
    writeFileSync(
      csv,
      ["Pupil's full name,Boy or girl,Arm,Born on,Guardian,Guardian's mobile", "Tolu Adebayo,Girl,JSS 1 Gold,04/02/2014,Mrs Kemi Adebayo,0803 555 0101", "Chinedu Eze,Boy,JSS 1 Gold,19/07/2013,Mr Ifeanyi Eze,0805 555 0102", "Halima Bello,Girl,JSS 1 Gold,11/11/2013,Mrs Aisha Bello,0807 555 0103"].join("\n"),
    );
    await still("new-features/22-kola-reads-any-spreadsheet", "owner", "desktop", async (p) => {
      await p.goto(`${S}/students/import`);
      await settle(p, 300);
      await p.locator(`input[type="file"]`).setInputFiles(csv);
      await p.getByRole("button", { name: "Check file" }).click();
      const matched = p.getByText("AI matched your column headings");
      await matched.waitFor({ timeout: 120_000 });
      await matched.scrollIntoViewIfNeeded();
    });
  },
};

/** A phone photo of a printed class test, drawn here so Kola has something to read (no real paper or pupils). */
async function testPaper() {
  const file = path.resolve(TMP, "test-paper.jpg");
  const ctx = await browser.newContext({ viewport: { width: 900, height: 1150 }, deviceScaleFactor: 1.5 });
  const p = await ctx.newPage();
  // The teacher's marked copy: the right option is ticked in red, so Kola copies the answers too.
  const qs = [
    ["What is 3/4 of 120?", ["80", "90", "100", "60"], 1],
    ["Simplify 18/24 to its lowest terms.", ["3/4", "2/3", "9/12", "6/8"], 0],
    ["Which of these is a prime number?", ["21", "27", "29", "33"], 2],
    ["Round 4.567 to two decimal places.", ["4.56", "4.57", "4.60", "4.5"], 1],
    ["What is the LCM of 4 and 6?", ["10", "12", "24", "2"], 1],
  ] as const;
  await p.setContent(`<body style="margin:0;background:#cfc8bb;display:grid;place-items:center;height:100vh">
    <div style="width:760px;background:#fbfaf6;padding:44px 52px;font:19px/1.55 'Times New Roman',serif;color:#222;transform:rotate(-1.2deg);box-shadow:0 8px 30px #0004">
      <div style="text-align:center;font-weight:bold;font-size:24px">ADALIN COLLEGE, LAGOS</div>
      <div style="text-align:center;margin-bottom:6px">First Term Class Test: Mathematics, JSS 1</div>
      <div style="display:flex;justify-content:space-between;border-bottom:1px solid #444;padding-bottom:8px;margin-bottom:14px"><span>Name: ______________________</span><span>Time: 20 minutes</span></div>
      <div style="font-style:italic;margin-bottom:10px">Marking guide: correct options circled.</div>
      ${qs.map(([q, o, a], i) => `<div style="margin:12px 0"><b>${i + 1}.</b> ${q}<div style="display:flex;gap:42px;margin:4px 0 0 26px">${o.map((x, j) => (j === a ? `<span style="border:2.5px solid #c0262d;border-radius:50%;padding:0 8px;margin:-3px -11px">(${"abcd"[j]}) ${x} <b style="color:#c0262d">&#10003;</b></span>` : `<span>(${"abcd"[j]}) ${x}</span>`)).join("")}</div></div>`).join("")}
    </div></body>`);
  await p.screenshot({ path: file, type: "jpeg", quality: 85 });
  await ctx.close();
  return file;
}

/** Saves a PDF the app makes, plus a PNG of its first page for quick viewing. */
async function savePdf(p: Page, href: string, name: string) {
  const r = await p.request.get(href);
  if (!r.ok()) throw new Error(`${name}: PDF answered ${r.status()}`);
  const pdf = path.join(NEW, `${name}.pdf`);
  writeFileSync(pdf, await r.body());
  spawnSync("qlmanage", ["-t", "-s", "2000", "-o", NEW, pdf], { stdio: "ignore" });
  if (existsSync(`${pdf}.png`)) {
    copyFileSync(`${pdf}.png`, path.join(NEW, `${name}.png`));
    rmSync(`${pdf}.png`);
  }
}

const only = process.argv.slice(2);
const failed: string[] = [];
// Sorted: integer-like keys ("10") would otherwise run before "01".
for (const [n, run] of Object.entries(capture).sort(([a], [b]) => a.localeCompare(b))) {
  if (only.length && !only.includes(n)) continue;
  scene = n;
  try {
    await run();
    console.log(`${n} done`);
  } catch (err) {
    failed.push(n);
    console.log(`${n} FAILED: ${(err as Error).message.split("\n")[0]}`);
  }
}
await browser.close();
copyFileSync("docs/brand/kola-wave.png", path.join(OUT, "14-end-card-kola-wave.png"));
copyFileSync("docs/brand/kola.png", path.join(OUT, "kola.png"));
convert();
console.log(failed.length ? `Failed: ${failed.join(", ")}` : "All captured.", OUT);
