/** Choices on the school sign-up form. Shared by the form, its server action and the admin console. */
export const SIGNUP_ROLES = ["Proprietor / owner", "Principal / head teacher", "School administrator", "Bursar / accountant", "Teacher", "Other"] as const;
export const SIGNUP_STUDENT_RANGES = ["Under 50", "50 to 150", "150 to 300", "300 to 600", "Over 600"] as const;
export const SIGNUP_HEARD_FROM = [
  "A visit from the Adalin team",
  "A phone call from Adalin",
  "A flyer",
  "Facebook or Instagram",
  "TikTok",
  "X (Twitter)",
  "LinkedIn",
  "YouTube",
  "Google search",
  "Another school or a friend",
  "Other",
] as const;

/** "+2348031234567" → "+234 803 123 4567", easier to read out on a call. Other numbers come back unchanged. */
export function displayPhone(phone: string) {
  const m = /^\+234(\d{3})(\d{3})(\d{4})$/.exec(phone);
  return m ? `+234 ${m[1]} ${m[2]} ${m[3]}` : phone;
}
