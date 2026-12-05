"use server";

import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { APP_NAME, RESET_TTL_MINUTES } from "@/lib/config";
import { appUrl, endSession, getCurrentUser, requestMeta, safeNext, startSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { schools } from "@/lib/db/schema";
import { AppError, userMessage } from "@/lib/errors";
import { formValues, type FormState } from "@/lib/form-state";
import { sendEmail } from "@/lib/mail";
import { authenticate, createPasswordReset, registerSchoolOwner, resetPassword, signupRateLimited } from "@/lib/services/accounts";
import { NIGERIAN_STATES } from "@/lib/nigeria";
import { normalizePhone } from "@/lib/services/students";
import { SIGNUP_HEARD_FROM, SIGNUP_ROLES, SIGNUP_STUDENT_RANGES } from "@/lib/signup-options";
import { newSignupAlert, signupReceivedEmail } from "@/lib/services/verification";
import { acceptInvitation } from "@/lib/services/staff";
import { emailSchema, fieldErrors, nameSchema, passwordSchema, schoolNameSchema } from "@/lib/validation";
import { TERMS_REQUIRED } from "@/components/terms-consent";

const PASSWORDS_DIFFER = "The passwords don't match.";

const pick = <T extends readonly string[]>(options: T, message: string) => z.enum(options as unknown as [T[number], ...T[number][]], { message });

const signupSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  password: passwordSchema,
  schoolName: schoolNameSchema,
  role: pick(SIGNUP_ROLES, "Choose your role at the school."),
  phone: z
    .string()
    .trim()
    .transform((v, ctx) => {
      const phone = normalizePhone(v);
      if (!phone) ctx.addIssue({ code: "custom", message: "Enter a phone number we can call, e.g. 0803 123 4567." });
      return phone ?? "";
    }),
  city: z.string().trim().min(2, "Enter the town or area, e.g. Lekki.").max(80),
  state: z.string().refine((v) => (NIGERIAN_STATES as readonly string[]).includes(v) || v === "Outside Nigeria", "Choose the state."),
  students: pick(SIGNUP_STUDENT_RANGES, "Choose roughly how many students."),
  heardFrom: z.preprocess((v) => (v === "" ? undefined : v), pick(SIGNUP_HEARD_FROM, "Choose an option.").optional()),
});

export async function signupAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const values = formValues(formData, ["name", "email", "schoolName", "role", "phone", "city", "state", "students", "heardFrom"]);
  // A hidden field people never see: only form-filling scripts put anything in it.
  if (String(formData.get("website") ?? "").trim()) return { error: "We couldn't create the school. Please try again.", values };
  const parsed = signupSchema.safeParse({ ...values, password: formData.get("password") });
  const terms: Record<string, string> = formData.get("terms") === "on" ? {} : { terms: TERMS_REQUIRED };
  const confirm: Record<string, string> = formData.get("password") === formData.get("confirm") ? {} : { confirm: PASSWORDS_DIFFER };
  if (!parsed.success) return { fieldErrors: { ...fieldErrors(parsed.error), ...confirm, ...terms }, values };
  if (confirm.confirm || terms.terms) return { fieldErrors: { ...confirm, ...terms }, values };

  const d = parsed.data;
  let slug: string;
  try {
    if (await signupRateLimited(getDb(), (await requestMeta()).ip)) {
      throw new AppError("Too many schools have been created from this connection. Please try again in an hour, or WhatsApp us.", "rate_limited");
    }
    const { user, school } = await registerSchoolOwner(getDb(), {
      name: d.name,
      email: d.email,
      password: d.password,
      schoolName: d.schoolName,
      verify: { phone: d.phone, city: d.city, state: d.state, signupInfo: { role: d.role, phone: d.phone, students: d.students, heardFrom: d.heardFrom } },
    });
    await startSession(user.id);
    slug = school.slug;
    const base = await appUrl();
    // Sent once the page has responded, so a slow mail provider never holds up sign-up.
    after(async () => {
      await sendEmail(signupReceivedEmail({ to: d.email, name: user.name, schoolName: school.name, phone: d.phone }));
      const alerts = newSignupAlert({
        schoolName: school.name,
        name: user.name,
        email: d.email,
        phone: d.phone,
        area: `${d.city}, ${d.state}`,
        info: { role: d.role, students: d.students, heardFrom: d.heardFrom },
        queueUrl: `${base}/admin/verify`,
      });
      for (const alert of alerts) await sendEmail(alert);
    });
  } catch (error) {
    return { error: userMessage(error), values };
  }
  redirect(`/pending/${slug}`);
}

const loginSchema = z.object({ email: emailSchema, password: z.string().min(1, "Enter your password.") });

export async function loginAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const values = formValues(formData, ["email"]);
  const parsed = loginSchema.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error), values };

  try {
    const { ip } = await requestMeta();
    const user = await authenticate(getDb(), parsed.data.email, parsed.data.password, ip);
    await startSession(user.id);
  } catch (error) {
    return { error: userMessage(error), values };
  }
  redirect(safeNext(formData.get("next")));
}

export async function logoutAction() {
  await endSession();
  redirect("/login");
}

export async function forgotPasswordAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const values = formValues(formData, ["email"]);
  const parsed = emailSchema.safeParse(formData.get("email"));
  if (!parsed.success) return { fieldErrors: { email: parsed.error.issues[0].message }, values };

  const success = "If that email has an account, a reset link is on its way. Check your inbox and spam folder.";
  try {
    const reset = await createPasswordReset(getDb(), parsed.data);
    if (!reset) return { success };
    const link = `${await appUrl()}/reset-password/${reset.token}`;
    const sent = await sendEmail({
      to: parsed.data,
      subject: `Reset your ${APP_NAME} password`,
      text: `Hi ${reset.user.name},\n\nUse this link to set a new password. It works once and expires in ${RESET_TTL_MINUTES} minutes:\n\n${link}\n\nIf you didn't ask for this, you can ignore this email.`,
      action: { label: "Set a new password", url: link },
    });
    // Local development without email configured: surface the link so the flow can be tested.
    if (!sent && process.env.NODE_ENV !== "production") return { success, data: { devLink: link } };
    return { success };
  } catch (error) {
    return { error: userMessage(error), values };
  }
}

export async function resetPasswordAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const token = String(formData.get("token") ?? "");
  const parsed = passwordSchema.safeParse(formData.get("password"));
  if (!parsed.success) return { fieldErrors: { password: parsed.error.issues[0].message } };
  if (formData.get("password") !== formData.get("confirm")) return { fieldErrors: { confirm: PASSWORDS_DIFFER } };

  try {
    const userId = await resetPassword(getDb(), token, parsed.data);
    await startSession(userId);
  } catch (error) {
    return { error: userMessage(error) };
  }
  redirect("/schools");
}

const acceptSchema = z.object({ name: nameSchema, password: passwordSchema });

export async function acceptInviteAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const token = String(formData.get("token") ?? "");
  const db = getDb();
  let schoolId: string;
  try {
    const current = await getCurrentUser();
    if (current) {
      ({ schoolId } = await acceptInvitation(db, token, { userId: current.id }));
    } else {
      const values = formValues(formData, ["name"]);
      const parsed = acceptSchema.safeParse({ name: formData.get("name"), password: formData.get("password") });
      if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error), values };
      if (formData.get("password") !== formData.get("confirm")) return { fieldErrors: { confirm: PASSWORDS_DIFFER }, values };
      const result = await acceptInvitation(db, token, parsed.data);
      schoolId = result.schoolId;
      await startSession(result.userId);
    }
  } catch (error) {
    return { error: userMessage(error) };
  }
  const [school] = await db.select({ slug: schools.slug }).from(schools).where(eq(schools.id, schoolId));
  if (!school) throw new AppError("School not found", "not_found");
  redirect(`/s/${school.slug}`);
}
