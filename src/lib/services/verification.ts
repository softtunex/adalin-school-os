import { and, count, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { APP_NAME, SUPPORT_WHATSAPP } from "../config";
import type { DB } from "../db/client";
import { membershipRoles, memberships, platformAudit, roles, schools, users } from "../db/schema";
import { AppError } from "../errors";
import { sendEmail, type Email } from "../mail";
import { displayPhone } from "../signup-options";
import type { Admin } from "./platform";

/*
 * School verification. A school created from the public sign-up waits as "pending" until someone at
 * Adalin calls the person who signed up, confirms the school is real, and verifies it in the admin
 * console. Until then its staff only see a waiting screen (see requireAccess). Rejected schools keep
 * their record, so the team can change its mind, but can't be used.
 */

export const VERIFY_PAGE_SIZE = 30;
export type VerificationView = "pending" | "verified" | "rejected";

/** First name for a greeting, skipping titles like Mrs or Dr. */
export function firstName(name: string) {
  return name.split(/\s+/).find((w) => !/^(mr|mrs|ms|miss|dr|prof|chief|alhaji|alhaja|pastor|rev)\.?$/i.test(w)) ?? name;
}

/** wa.me link for a phone saved as +234…, or null. */
export function whatsappLink(phone: string | null | undefined) {
  const digits = phone?.replace(/\D/g, "");
  return digits && digits.length >= 10 ? `https://wa.me/${digits}` : null;
}

async function owners(db: DB, schoolId: string) {
  return db
    .selectDistinct({ name: users.name, email: users.email })
    .from(memberships)
    .innerJoin(membershipRoles, eq(membershipRoles.membershipId, memberships.id))
    .innerJoin(roles, eq(roles.id, membershipRoles.roleId))
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.schoolId, schoolId), eq(memberships.status, "active"), eq(roles.key, "owner"), isNull(memberships.supportUntil)));
}

// ---------- Emails ----------

/** To the person who signed up: thanks, and what happens next. */
export function signupReceivedEmail(input: { to: string; name: string; schoolName: string; phone: string }): Email {
  return {
    to: input.to,
    subject: `We're verifying ${input.schoolName}`,
    text: [
      `Hi ${firstName(input.name)},`,
      `Thank you for signing up ${input.schoolName} to ${APP_NAME}.`,
      `Before your dashboard opens, someone from the Adalin team will call or WhatsApp you on ${displayPhone(input.phone)} to confirm your school. We do this for every school, to keep ${APP_NAME} for real schools only. It usually happens within one working day.`,
      `Can't wait? WhatsApp us on ${SUPPORT_WHATSAPP}.`,
    ].join("\n\n"),
  };
}

/** To the owners once verified: the school is open, and the first steps. */
export function schoolVerifiedEmail(input: { to: string; name: string; schoolName: string; dashboard: string }): Email {
  return {
    to: input.to,
    subject: `${input.schoolName} is ready on ${APP_NAME}`,
    text: [
      `Hi ${firstName(input.name)},`,
      `Thank you for speaking with us. ${input.schoolName} is verified and your dashboard is open.`,
      "Three steps to get going:\n1. Set up your classes and subjects. It takes about a minute.\n2. Add your students, one at a time or all at once from Excel.\n3. Invite your staff, each with the right role.",
      `${input.schoolName} starts on the Free plan: up to 50 students and 5 staff. You can try Standard or Premium free for 30 days from Settings, Plan & billing.`,
      "Your school's dashboard:",
      input.dashboard,
    ].join("\n\n"),
    action: { label: "Open your dashboard", url: input.dashboard },
  };
}

function schoolRejectedEmail(input: { to: string; name: string; schoolName: string; reason: string }): Email {
  return {
    to: input.to,
    subject: `About your ${APP_NAME} sign-up`,
    text: [
      `Hi ${firstName(input.name)},`,
      `We weren't able to verify ${input.schoolName}. ${input.reason}`,
      `If you think this is a mistake, WhatsApp us on ${SUPPORT_WHATSAPP} and we'll take another look.`,
    ].join("\n\n"),
  };
}

/** To the Adalin team (PLATFORM_ADMIN_EMAILS): a new school is waiting for a call. */
export function newSignupAlert(input: { schoolName: string; name: string; email: string; phone: string; area: string; info: { role?: string; students?: string; heardFrom?: string }; queueUrl: string }): Email[] {
  const team = (process.env.PLATFORM_ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
  const text = [
    `${input.schoolName} signed up and is waiting to be verified.`,
    [
      `Name: ${input.name}${input.info.role ? ` (${input.info.role})` : ""}`,
      `Phone: ${displayPhone(input.phone)}`,
      `Email: ${input.email}`,
      `Area: ${input.area}`,
      input.info.students ? `Students: ${input.info.students}` : null,
      input.info.heardFrom ? `Heard about us from: ${input.info.heardFrom}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
    "Call them, then verify or reject the school in the admin console.",
  ].join("\n\n");
  return team.map((to) => ({ to, subject: `New school to verify: ${input.schoolName}`, text, action: { label: "Open the queue", url: input.queueUrl } }));
}

// ---------- Queue ----------

export async function verificationCounts(db: DB) {
  const [row] = await db
    .select({
      pending: sql<number>`count(*) filter (where ${schools.verification} = 'pending')`.mapWith(Number),
      verifiedThisMonth: sql<number>`count(*) filter (where ${schools.verification} = 'verified' and ${schools.verifiedAt} >= date_trunc('month', now()))`.mapWith(Number),
      rejectedThisMonth: sql<number>`count(*) filter (where ${schools.verification} = 'rejected' and ${schools.verifiedAt} >= date_trunc('month', now()))`.mapWith(Number),
      oldestPending: sql<Date | null>`min(${schools.createdAt}) filter (where ${schools.verification} = 'pending')`.mapWith((v) => (v ? new Date(v) : null)),
    })
    .from(schools);
  return row;
}

/** The person who signed each school up: the first owner by join date. */
const signupPerson = sql<{ name: string; email: string | null } | null>`(
  select json_build_object('name', u.name, 'email', u.email)
  from memberships m
  join membership_roles mr on mr.membership_id = m.id
  join roles r on r.id = mr.role_id and r.key = 'owner'
  join users u on u.id = m.user_id
  where m.school_id = "schools"."id" and m.support_until is null
  order by m.created_at asc
  limit 1
)`;

export async function listVerification(db: DB, filter: { view?: string; q?: string; page?: number } = {}) {
  const view: VerificationView = filter.view === "verified" || filter.view === "rejected" ? filter.view : "pending";
  const where: SQL[] = [eq(schools.verification, view)];
  // Only schools that came through the sign-up form are worth showing under "verified".
  if (view === "verified") where.push(sql`${schools.verifiedAt} is not null`);
  if (filter.q) {
    const like = `%${filter.q}%`;
    where.push(or(ilike(schools.name, like), ilike(schools.email, like), ilike(schools.phone, like), ilike(schools.city, like))!);
  }
  const page = Math.max(1, filter.page ?? 1);
  const [[{ total }], rows] = await Promise.all([
    db.select({ total: count() }).from(schools).where(and(...where)),
    db
      .select({ school: schools, person: signupPerson })
      .from(schools)
      .where(and(...where))
      .orderBy(view === "pending" ? schools.createdAt : desc(schools.verifiedAt))
      .limit(VERIFY_PAGE_SIZE)
      .offset((page - 1) * VERIFY_PAGE_SIZE),
  ]);
  return { view, rows, total };
}

// ---------- Decisions ----------

async function schoolOrThrow(db: DB, id: string) {
  const [s] = await db.select().from(schools).where(eq(schools.id, id));
  if (!s) throw new AppError("That school wasn't found.", "not_found");
  return s;
}

async function log(db: DB, admin: Admin, action: string, summary: string, schoolId: string) {
  await db.insert(platformAudit).values({ actorId: admin.id, actorName: admin.name, schoolId, action, summary });
}

/** Opens the school to its staff and emails its owners. `appUrl` builds the dashboard link. */
export async function verifySchool(db: DB, admin: Admin, schoolId: string, note: string, appUrl: string) {
  const school = await schoolOrThrow(db, schoolId);
  if (school.verification === "verified") throw new AppError("This school is already verified.", "conflict");
  const info = { ...school.signupInfo };
  delete info.rejectReason;
  await db.update(schools).set({ verification: "verified", verifiedAt: new Date(), verifiedBy: admin.name, signupInfo: info }).where(eq(schools.id, schoolId));
  await log(db, admin, "school.verified", `Verified ${school.name}${note.trim() ? ` (${note.trim()})` : ""}`, schoolId);
  const dashboard = `${appUrl}/s/${school.slug}?welcome=1`;
  for (const o of await owners(db, schoolId)) if (o.email) await sendEmail(schoolVerifiedEmail({ to: o.email, name: o.name, schoolName: school.name, dashboard }));
}

/** Keeps the school closed. The reason is shown to the owner on the waiting screen and in the email. */
export async function rejectSchool(db: DB, admin: Admin, schoolId: string, reason: string, notify: boolean) {
  const school = await schoolOrThrow(db, schoolId);
  const why = reason.trim();
  if (why.length < 3) throw new AppError("Say why, in a sentence the school will see.", "invalid");
  if (school.verification === "rejected") throw new AppError("This school is already rejected.", "conflict");
  await db
    .update(schools)
    .set({ verification: "rejected", verifiedAt: new Date(), verifiedBy: admin.name, signupInfo: { ...school.signupInfo, rejectReason: why } })
    .where(eq(schools.id, schoolId));
  await log(db, admin, "school.rejected", `Rejected ${school.name} (${why})`, schoolId);
  if (notify) for (const o of await owners(db, schoolId)) if (o.email) await sendEmail(schoolRejectedEmail({ to: o.email, name: o.name, schoolName: school.name, reason: why }));
}
