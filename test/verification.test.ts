import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/lib/db/client";
import { platformAudit, schools, users } from "@/lib/db/schema";
import { schoolClosed } from "@/lib/auth/school-closed";
import { addSchool, registerSchoolOwner, SIGNUPS_PER_IP_PER_HOUR, signupRateLimited } from "@/lib/services/accounts";
import { getApplyPage } from "@/lib/services/admissions";
import { listSchools, platformOverview, requirePlatformAdmin, type Admin } from "@/lib/services/platform";
import { listVerification, newSignupAlert, rejectSchool, verificationCounts, verifySchool, whatsappLink } from "@/lib/services/verification";
import { createTestDatabase } from "./helpers";

let database: Database;
let admin: Admin;

const signup = (n: string) =>
  registerSchoolOwner(database.db, {
    name: `Mrs ${n}`,
    email: `${n.toLowerCase()}@verify.test`,
    password: "Verify1234",
    schoolName: `${n} Academy`,
    verify: { phone: "+2348031234567", city: "Lekki", state: "Lagos", signupInfo: { role: "Proprietor / owner", phone: "+2348031234567", students: "150 to 300", heardFrom: "A flyer" } },
  });

const schoolRow = async (id: string) => (await database.db.select().from(schools).where(eq(schools.id, id)))[0];

beforeAll(async () => {
  database = await createTestDatabase();
  const a = await registerSchoolOwner(database.db, { name: "Ade Support", email: "ade@verify.test", password: "Verify1234", schoolName: "Adalin Sandbox" });
  await database.db.update(users).set({ isPlatformAdmin: true }).where(eq(users.id, a.user.id));
  admin = await requirePlatformAdmin(database.db, a.user.id);
});

afterAll(async () => {
  await database.close();
});

describe("school verification", () => {
  it("keeps schools from the public sign-up closed, with the details the team needs", async () => {
    const { school } = await signup("Waiting");
    expect(school.verification).toBe("pending");
    expect(schoolClosed(school)).toBe(true);
    expect(school).toMatchObject({ phone: "+2348031234567", city: "Lekki", state: "Lagos", email: "waiting@verify.test" });
    expect(school.signupInfo).toMatchObject({ role: "Proprietor / owner", students: "150 to 300", heardFrom: "A flyer" });
    // No public admissions form for a school nobody has checked.
    expect(await getApplyPage(database.db, school.slug)).toBeNull();
  });

  it("leaves schools created without the sign-up checks (seeds, tests) open", async () => {
    const [sandbox] = await database.db.select().from(schools).where(eq(schools.name, "Adalin Sandbox"));
    expect(sandbox.verification).toBe("verified");
    expect(schoolClosed(sandbox)).toBe(false);
  });

  it("stops an unverified owner opening a second school to get round the check", async () => {
    const { user } = await signup("Sneaky");
    const second = await addSchool(database.db, user, "Sneaky Annex");
    expect(second.verification).toBe("pending");
  });

  it("lists waiting schools with the person who signed up, and counts them", async () => {
    const { view, rows, total } = await listVerification(database.db, { q: "Waiting" });
    expect(view).toBe("pending");
    expect(total).toBe(1);
    expect(rows[0].person).toMatchObject({ name: "Mrs Waiting", email: "waiting@verify.test" });
    const counts = await verificationCounts(database.db);
    expect(counts.pending).toBeGreaterThanOrEqual(3);
    expect((await platformOverview(database.db)).toVerify).toBe(counts.pending);
    expect((await listSchools(database.db, { status: "unverified" })).total).toBe(counts.pending);
  });

  it("opens a school when the team verifies it, and logs who did", async () => {
    const { school } = await signup("Opened");
    await verifySchool(database.db, admin, school.id, "Spoke to the proprietor", "https://app.test");
    const row = await schoolRow(school.id);
    expect(row).toMatchObject({ verification: "verified", verifiedBy: "Ade Support" });
    expect(row.verifiedAt).toBeInstanceOf(Date);
    expect(schoolClosed(row)).toBe(false);
    const [log] = await database.db.select().from(platformAudit).where(eq(platformAudit.schoolId, school.id));
    expect(log.summary).toBe("Verified Opened Academy (Spoke to the proprietor)");
    await expect(verifySchool(database.db, admin, school.id, "", "https://app.test")).rejects.toThrow("already verified");
  });

  it("rejects with a reason the school sees, and can still verify it later", async () => {
    const { school } = await signup("Fake");
    await expect(rejectSchool(database.db, admin, school.id, "", false)).rejects.toThrow("Say why");
    await rejectSchool(database.db, admin, school.id, "The phone number doesn't work.", false);
    let row = await schoolRow(school.id);
    expect(row.verification).toBe("rejected");
    expect(row.signupInfo.rejectReason).toBe("The phone number doesn't work.");
    expect(schoolClosed(row)).toBe(true);
    expect((await listVerification(database.db, { view: "rejected" })).rows.map((r) => r.school.id)).toContain(school.id);

    await verifySchool(database.db, admin, school.id, "Called back from another line", "https://app.test");
    row = await schoolRow(school.id);
    expect(row.verification).toBe("verified");
    expect(row.signupInfo.rejectReason).toBeUndefined();
  });

  it("treats a suspended school as closed too", () => {
    expect(schoolClosed({ verification: "verified", status: "suspended" })).toBe(true);
    expect(schoolClosed({ verification: "verified", status: "read_only" })).toBe(false);
  });

  it("limits how many schools one connection can create in an hour", async () => {
    for (let i = 0; i < SIGNUPS_PER_IP_PER_HOUR; i++) expect(await signupRateLimited(database.db, "203.0.113.7")).toBe(false);
    expect(await signupRateLimited(database.db, "203.0.113.7")).toBe(true);
    expect(await signupRateLimited(database.db, "203.0.113.8")).toBe(false);
    expect(await signupRateLimited(database.db, null)).toBe(false);
  });

  it("alerts every Adalin admin email and builds WhatsApp links", () => {
    const before = process.env.PLATFORM_ADMIN_EMAILS;
    process.env.PLATFORM_ADMIN_EMAILS = "a@adalin.test, b@adalin.test";
    const alerts = newSignupAlert({ schoolName: "X Academy", name: "Mrs X", email: "x@x.test", phone: "+2348031234567", area: "Lekki, Lagos", info: { role: "Proprietor / owner" }, queueUrl: "https://app.test/admin/verify" });
    process.env.PLATFORM_ADMIN_EMAILS = before;
    expect(alerts.map((a) => a.to)).toEqual(["a@adalin.test", "b@adalin.test"]);
    expect(alerts[0].text).toContain("Phone: +234 803 123 4567");
    expect(whatsappLink("+234 803 123 4567")).toBe("https://wa.me/2348031234567");
    expect(whatsappLink(null)).toBeNull();
  });
});
