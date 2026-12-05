/** Not verified by Adalin yet, rejected, or suspended: nobody at the school can use it. */
export function schoolClosed(school: { verification: string; status: string }) {
  return school.verification !== "verified" || school.status === "suspended";
}
