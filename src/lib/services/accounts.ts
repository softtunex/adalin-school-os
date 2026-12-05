import { and, count, eq, gt, isNull, sql } from "drizzle-orm";
import { RESET_TTL_MINUTES, SESSION_TTL_DAYS } from "../config";
import { TERMS_VERSION } from "../legal";
import { burnPasswordCheck, hashPassword, hashToken, newToken, verifyPassword } from "../auth/crypto";
import type { DB, Tx } from "../db/client";
import { loginAttempts, membershipRoles, memberships, passwordResets, roles, schools, sessions, users, type SignupInfo } from "../db/schema";
import { AppError } from "../errors";
import { recordAudit } from "./audit";
import { TRIAL_DAYS } from "./billing";
import { EXTRA_SCHOOL_AFTER_TRIAL, limitMessage, newSchoolTerms } from "./school-limits";
import { provisionSystemRoles, uniqueSlug } from "./schools";

export type RegisterInput = {
  name: string;
  email: string;
  password: string;
  schoolName: string;
  /**
   * Set by the public sign-up form: the school waits for the Adalin team to verify it, and these
   * details tell the team who to call. Left out (seeds, tests), the school is verified at once.
   */
  verify?: { phone: string; city: string; state: string; signupInfo: SignupInfo };
};

/** Sign-ups allowed from one network address per hour, so a script can't fill the platform with fake schools. */
export const SIGNUPS_PER_IP_PER_HOUR = 5;

/** True when this address has already created too many schools in the last hour. Records the attempt otherwise. */
export async function signupRateLimited(db: DB, ip: string | null) {
  // The live site always sees a real address; this machine's own address only happens in development and tests.
  if (!ip || ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1") return false;
  const key = `signup:${ip}`;
  const since = new Date(Date.now() - 60 * 60_000);
  const [row] = await db
    .select({ n: count() })
    .from(loginAttempts)
    .where(and(eq(loginAttempts.key, key), gt(loginAttempts.createdAt, since)));
  if ((row?.n ?? 0) >= SIGNUPS_PER_IP_PER_HOUR) return true;
  await db.insert(loginAttempts).values({ key, succeeded: true });
  return false;
}

/** Whether the user owns at least one school Adalin has verified (their extra schools then skip the check). */
async function ownsVerifiedSchool(db: DB | Tx, userId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(memberships)
    .innerJoin(schools, eq(schools.id, memberships.schoolId))
    .innerJoin(membershipRoles, eq(membershipRoles.membershipId, memberships.id))
    .innerJoin(roles, eq(roles.id, membershipRoles.roleId))
    .where(and(eq(memberships.userId, userId), eq(roles.key, "owner"), eq(schools.verification, "verified"), isNull(memberships.supportUntil)));
  return (row?.n ?? 0) > 0;
}

export async function findUserByEmail(db: DB, email: string) {
  const [user] = await db
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = ${email.toLowerCase()}`)
    .limit(1);
  return user ?? null;
}

/** Creates the owner's account and their school, on the Free plan. */
export async function registerSchoolOwner(db: DB, input: RegisterInput) {
  if (await findUserByEmail(db, input.email)) {
    throw new AppError("An account with this email already exists. Log in instead.", "conflict");
  }
  const passwordHash = await hashPassword(input.password);

  return db.transaction(async (tx) => {
    const [user] = await tx.insert(users).values({ name: input.name, email: input.email, passwordHash }).returning();
    const v = input.verify;
    const school = await createSchoolForUser(
      tx,
      user,
      input.schoolName,
      v ? { verification: "pending", phone: v.phone, city: v.city, state: v.state, email: input.email, signupInfo: v.signupInfo } : {},
    );
    return { user, school };
  });
}

/** Creates a school on the Free plan with the given user as its Proprietor. */
export async function createSchoolForUser(tx: Tx, user: { id: string; name: string }, schoolName: string, extra: Partial<typeof schools.$inferInsert> = {}) {
  const slug = await uniqueSlug(tx, schoolName);
  // Creating a school means accepting the terms for it (the sign-up forms require the box).
  const [school] = await tx.insert(schools).values({ ...extra, name: schoolName, slug, planKey: "free", termsAcceptedAt: new Date(), termsVersion: TERMS_VERSION, termsAcceptedBy: user.id }).returning();
  const schoolRoles = await provisionSystemRoles(tx, school.id);
  const ownerRole = schoolRoles.find((r) => r.key === "owner")!;
  const [membership] = await tx
    .insert(memberships)
    .values({ schoolId: school.id, userId: user.id, jobTitle: "Proprietor" })
    .returning();
  await tx.insert(membershipRoles).values({ schoolId: school.id, membershipId: membership.id, roleId: ownerRole.id });
  await tx.update(users).set({ lastSchoolId: school.id }).where(eq(users.id, user.id));
  await recordAudit(tx, school.id, { userId: user.id, name: user.name }, {
    action: "school.created",
    summary: `${user.name} created ${school.name}`,
    entityType: "school",
    entityId: school.id,
  });
  return school;
}

/**
 * Another school for a proprietor (see school-limits). Their first free school stays the only free
 * one: any other starts on a free trial of `trialPlan`, ending onto Basic unless they choose a plan.
 */
export async function addSchool(db: DB, user: { id: string; name: string }, schoolName: string, trialPlan: "standard" | "premium" = "standard") {
  const terms = await newSchoolTerms(db, user.id);
  if (terms.atLimit) throw new AppError(limitMessage(), "limit");
  return db.transaction(async (tx) => {
    // Someone whose own school is still waiting for verification can't skip the check with a second school.
    const verified = await ownsVerifiedSchool(tx, user.id);
    const school = await createSchoolForUser(tx, user, schoolName, verified ? {} : { verification: "pending" });
    if (!terms.freeSchool) return school;
    const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 86_400_000);
    const [onTrial] = await tx
      .update(schools)
      .set({ planKey: trialPlan, trialReturnPlanKey: EXTRA_SCHOOL_AFTER_TRIAL, trialEndsAt, trialUsed: true })
      .where(eq(schools.id, school.id))
      .returning();
    return onTrial;
  });
}

const MAX_FAILURES_PER_ACCOUNT = 5;
const MAX_FAILURES_PER_IP = 30;
const WINDOW_MINUTES = 15;

async function recentFailures(db: DB, key: string) {
  const since = new Date(Date.now() - WINDOW_MINUTES * 60_000);
  const [row] = await db
    .select({ n: count() })
    .from(loginAttempts)
    .where(and(eq(loginAttempts.key, key), eq(loginAttempts.succeeded, false), gt(loginAttempts.createdAt, since)));
  return row?.n ?? 0;
}

export async function authenticate(db: DB, email: string, password: string, ip: string | null) {
  const accountKey = `email:${email.toLowerCase()}`;
  const ipKey = ip ? `ip:${ip}` : null;
  if (
    (await recentFailures(db, accountKey)) >= MAX_FAILURES_PER_ACCOUNT ||
    (ipKey && (await recentFailures(db, ipKey)) >= MAX_FAILURES_PER_IP)
  ) {
    throw new AppError(`Too many failed attempts. Wait ${WINDOW_MINUTES} minutes or reset your password.`, "rate_limited");
  }

  const user = await findUserByEmail(db, email);
  const ok = user?.passwordHash ? await verifyPassword(user.passwordHash, password) : (await burnPasswordCheck(password), false);

  const keys = ipKey ? [accountKey, ipKey] : [accountKey];
  await db.insert(loginAttempts).values(keys.map((key) => ({ key, succeeded: ok })));
  if (!ok || !user) throw new AppError("That email and password don't match.", "invalid");
  return user;
}

export async function createSession(db: DB, userId: string, meta: { ip?: string | null; userAgent?: string | null; method?: string } = {}) {
  const token = newToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 86_400_000);
  await db.insert(sessions).values({
    tokenHash: hashToken(token),
    userId,
    expiresAt,
    ip: meta.ip ?? null,
    userAgent: meta.userAgent?.slice(0, 300) ?? null,
    method: meta.method ?? "password",
  });
  return { token, expiresAt };
}

export async function getUserBySessionToken(db: DB, token: string) {
  return (await getSessionByToken(db, token))?.user ?? null;
}

/** The signed-in person and how they signed in. */
export async function getSessionByToken(db: DB, token: string) {
  const [row] = await db
    .select({ user: users, method: sessions.method })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  return row ?? null;
}

export async function revokeSession(db: DB, token: string) {
  await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
}

export async function revokeAllSessions(db: DB, userId: string) {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

/** Returns a reset token for the email, or null when no account exists. Callers must not reveal which. */
/** Reset emails per account per hour. Past it, requests quietly do nothing, so an inbox can't be flooded. */
export const RESETS_PER_HOUR = 3;

export async function createPasswordReset(db: DB, email: string) {
  const user = await findUserByEmail(db, email);
  if (!user) return null;
  const [{ n }] = await db
    .select({ n: count() })
    .from(passwordResets)
    .where(and(eq(passwordResets.userId, user.id), gt(passwordResets.createdAt, new Date(Date.now() - 3_600_000))));
  if (n >= RESETS_PER_HOUR) return null;
  const token = newToken();
  await db.insert(passwordResets).values({
    tokenHash: hashToken(token),
    userId: user.id,
    expiresAt: new Date(Date.now() + RESET_TTL_MINUTES * 60_000),
  });
  return { token, user };
}

export async function resetPassword(db: DB, token: string, newPassword: string) {
  const tokenHash = hashToken(token);
  const [reset] = await db
    .select()
    .from(passwordResets)
    .where(and(eq(passwordResets.tokenHash, tokenHash), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, new Date())))
    .limit(1);
  if (!reset) throw new AppError("This reset link has expired or was already used. Request a new one.", "invalid");
  const passwordHash = await hashPassword(newPassword);
  await db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash }).where(eq(users.id, reset.userId));
    await tx.update(passwordResets).set({ usedAt: new Date() }).where(eq(passwordResets.tokenHash, tokenHash));
    await tx.delete(sessions).where(eq(sessions.userId, reset.userId));
  });
  return reset.userId;
}

export async function changePassword(db: DB, userId: string, currentPassword: string, newPassword: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user?.passwordHash || !(await verifyPassword(user.passwordHash, currentPassword))) {
    throw new AppError("Your current password is incorrect.", "invalid");
  }
  await db.update(users).set({ passwordHash: await hashPassword(newPassword) }).where(eq(users.id, userId));
}
