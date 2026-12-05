import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { logoutAction } from "@/app/(auth)/actions";
import { ButtonLink } from "@/components/ui/button";
import { Alert } from "@/components/ui/display";
import { SUPPORT_WHATSAPP, SUPPORT_WHATSAPP_LINK } from "@/lib/config";
import { requireUser } from "@/lib/auth/session";
import { schoolClosed } from "@/lib/auth/school-closed";
import { getDb } from "@/lib/db/client";
import { loadAccess } from "@/lib/services/access";
import { displayPhone } from "@/lib/signup-options";

export const metadata: Metadata = { title: "We're confirming your school" };

/** Where a school's staff land while Adalin hasn't verified the school yet, or has closed it. */
export default async function PendingPage({ params }: { params: Promise<{ slug: string }> }) {
  const user = await requireUser();
  const { slug } = await params;
  const access = await loadAccess(getDb(), user.id, slug);
  if (!access) notFound();
  const { school } = access;
  if (!schoolClosed(school)) redirect(`/s/${slug}`);

  const phone = school.signupInfo.phone ?? school.phone;
  const whatsapp = (
    <a href={SUPPORT_WHATSAPP_LINK} target="_blank" rel="noopener noreferrer" className="font-semibold text-blue hover:underline">
      {SUPPORT_WHATSAPP}
    </a>
  );

  let title: string;
  let body: React.ReactNode;
  if (school.verification === "rejected") {
    title = `We couldn't verify ${school.name}`;
    body = (
      <>
        {school.signupInfo.rejectReason ? <p className="fs-15.5 text-body">{school.signupInfo.rejectReason}</p> : null}
        <p className="fs-15.5 text-body">If you think this is a mistake, WhatsApp us on {whatsapp} and we&apos;ll take another look.</p>
      </>
    );
  } else if (school.verification === "pending") {
    title = `Thank you. We're confirming ${school.name}.`;
    body = (
      <>
        <p className="fs-15.5 text-body">
          Someone from the Adalin team will call or WhatsApp you{phone ? <> on <span className="font-semibold text-ink">{displayPhone(phone)}</span></> : null} to confirm your school. It usually takes less than a working
          day.
        </p>
        <p className="fs-15.5 text-body">Once that&apos;s done, we&apos;ll email you and your dashboard opens here.</p>
        <Alert tone="blue">Can&apos;t wait? WhatsApp us on {whatsapp}.</Alert>
      </>
    );
  } else {
    title = `${school.name} is paused`;
    body = <p className="fs-15.5 text-body">Adalin has paused this school&apos;s account. WhatsApp us on {whatsapp} to sort it out.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-display fs-32 font-black leading-tight tracking-[-0.02em]">{title}</h1>
      {body}
      <div className="mt-2 flex flex-wrap items-center gap-4">
        {school.verification === "pending" ? (
          <ButtonLink href={`/s/${slug}`} variant="secondary">
            Check again
          </ButtonLink>
        ) : null}
        <form action={logoutAction}>
          <button className="fs-14.5 font-semibold text-muted hover:text-ink">Log out</button>
        </form>
      </div>
    </div>
  );
}
