"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Alert } from "@/components/ui/display";
import { Field, Input, Select } from "@/components/ui/form";
import { TermsConsent } from "@/components/terms-consent";
import { initialFormState } from "@/lib/form-state";
import { NIGERIAN_STATES } from "@/lib/nigeria";
import { SIGNUP_HEARD_FROM, SIGNUP_ROLES, SIGNUP_STUDENT_RANGES } from "@/lib/signup-options";
import { signupAction } from "../actions";
import { PasswordInput } from "@/components/ui/password-input";

export function SignupForm() {
  const [state, action] = useActionState(signupAction, initialFormState);
  const fe = state.fieldErrors ?? {};
  const v = state.values ?? {};
  return (
    <form action={action} className="mt-8 flex flex-col gap-5" noValidate>
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <Field label="School name" htmlFor="schoolName" error={fe.schoolName}>
        <Input id="schoolName" name="schoolName" placeholder="e.g. Adalin College" defaultValue={v.schoolName} aria-invalid={!!fe.schoolName} required />
      </Field>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Town or area" htmlFor="city" error={fe.city}>
          <Input id="city" name="city" placeholder="e.g. Lekki" autoComplete="address-level2" defaultValue={v.city} aria-invalid={!!fe.city} required />
        </Field>
        <Field label="State" htmlFor="state" error={fe.state}>
          <Select id="state" name="state" defaultValue={v.state ?? ""} aria-invalid={!!fe.state} required>
            <option value="" disabled>
              Choose…
            </option>
            {NIGERIAN_STATES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
            <option value="Outside Nigeria">Outside Nigeria</option>
          </Select>
        </Field>
      </div>
      <Field label="Number of students" htmlFor="students" error={fe.students}>
        <Select id="students" name="students" defaultValue={v.students ?? ""} aria-invalid={!!fe.students} required>
          <option value="" disabled>
            Choose…
          </option>
          {SIGNUP_STUDENT_RANGES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Your full name" htmlFor="name" error={fe.name}>
        <Input id="name" name="name" autoComplete="name" defaultValue={v.name} aria-invalid={!!fe.name} required />
      </Field>
      <Field label="Your role at the school" htmlFor="role" error={fe.role}>
        <Select id="role" name="role" defaultValue={v.role ?? ""} aria-invalid={!!fe.role} required>
          <option value="" disabled>
            Choose…
          </option>
          {SIGNUP_ROLES.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Phone number" htmlFor="phone" error={fe.phone} hint="We'll call or WhatsApp this number to confirm your school.">
        <Input id="phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" defaultValue={v.phone} aria-invalid={!!fe.phone} required />
      </Field>
      <Field label="Email" htmlFor="email" error={fe.email}>
        <Input id="email" name="email" type="email" autoComplete="email" defaultValue={v.email} aria-invalid={!!fe.email} required />
      </Field>
      <Field label="Password" htmlFor="password" error={fe.password} hint="At least 8 characters, with a letter and a number.">
        <PasswordInput id="password" name="password" autoComplete="new-password" aria-invalid={!!fe.password} required />
      </Field>
      <Field label="Confirm password" htmlFor="confirm" error={fe.confirm}>
        <PasswordInput id="confirm" name="confirm" autoComplete="new-password" aria-invalid={!!fe.confirm} required />
      </Field>
      <Field label="How did you hear about us? (optional)" htmlFor="heardFrom" error={fe.heardFrom}>
        <Select id="heardFrom" name="heardFrom" defaultValue={v.heardFrom ?? ""}>
          <option value="">Choose…</option>
          {SIGNUP_HEARD_FROM.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </Select>
      </Field>
      {/* Hidden from people and screen readers; form-filling scripts fill it and get turned away. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label htmlFor="website">Website</label>
        <input id="website" name="website" type="text" tabIndex={-1} autoComplete="off" />
      </div>
      <TermsConsent error={fe.terms} />
      <SubmitButton size="lg" pendingText="Creating your school…">
        Create school
      </SubmitButton>
    </form>
  );
}
