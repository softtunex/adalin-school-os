import Link from "next/link";
import { PageBody, Topbar } from "@/components/topbar";
import { Pagination, SearchInput } from "@/components/ui/data";
import { EmptyState, StatCard, StatGrid, Table, TableCard, Td, Th } from "@/components/ui/display";
import { cn } from "@/lib/cn";
import { getDb } from "@/lib/db/client";
import { listVerification, verificationCounts, VERIFY_PAGE_SIZE, whatsappLink } from "@/lib/services/verification";
import { displayPhone } from "@/lib/signup-options";
import { RejectButton, VerifyButton } from "../admin-client";
import { when, whenTime } from "../shared";

export const metadata = { title: "To verify" };

type SP = { view?: string; q?: string; page?: string };

const VIEWS = [
  ["pending", "Waiting"],
  ["verified", "Verified"],
  ["rejected", "Rejected"],
] as const;

function hoursSince(d: Date | null) {
  if (!d) return null;
  return Math.floor((Date.now() - d.getTime()) / 3_600_000);
}

export default async function AdminVerify({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const db = getDb();
  const page = Number(sp.page) || 1;
  const [counts, { view, rows, total }] = await Promise.all([verificationCounts(db), listVerification(db, { view: sp.view, q: sp.q, page })]);
  const oldest = hoursSince(counts.oldestPending);
  const tabHref = (v: string) => `/admin/verify${v === "pending" ? "" : `?view=${v}`}`;

  return (
    <>
      <Topbar title="To verify" context="New schools wait here until someone at Adalin has called them" />
      <PageBody>
        <StatGrid>
          <StatCard label="Waiting" value={counts.pending} icon="clock" tone={counts.pending ? "warning" : "success"} caption={counts.pending ? `Oldest signed up ${oldest === 0 ? "within the hour" : `${oldest} hours ago`}` : "Nobody waiting"} />
          <StatCard label="Verified this month" value={counts.verifiedThisMonth} icon="check" tone="success" caption="Dashboards opened" />
          <StatCard label="Rejected this month" value={counts.rejectedThisMonth} icon="alert" tone="neutral" caption="Not real schools, or unreachable" />
          <StatCard label="Aim" value="1 day" icon="phone" tone="brand" caption="Call every new school within a working day" />
        </StatGrid>

        <TableCard
          toolbar={
            <>
              <nav className="flex gap-1" aria-label="Show">
                {VIEWS.map(([v, label]) => (
                  <Link
                    key={v}
                    href={tabHref(v)}
                    aria-current={view === v ? "page" : undefined}
                    className={cn("rounded-full px-3.5 py-1.5 fs-14 font-semibold", view === v ? "bg-ink text-canvas" : "text-muted hover:bg-paper hover:text-ink")}
                  >
                    {label}
                    {v === "pending" && counts.pending ? ` (${counts.pending})` : ""}
                  </Link>
                ))}
              </nav>
              <SearchInput placeholder="School, phone, email or town…" />
            </>
          }
          footer={<Pagination page={page} pageSize={VERIFY_PAGE_SIZE} total={total} noun="schools" />}
        >
          {rows.length === 0 ? (
            <EmptyState icon="check" title={view === "pending" ? "Nobody waiting" : "Nothing here yet"}>
              {view === "pending" ? "New sign-ups appear here, and the team gets an email for each one." : "Try the other tabs or clear the search."}
            </EmptyState>
          ) : (
            <Table minWidth="min-w-[860px]">
              <thead>
                <tr>
                  <Th>School</Th>
                  <Th>Signed up by</Th>
                  <Th>Phone</Th>
                  <Th>Students</Th>
                  <Th>Heard from</Th>
                  <Th>{view === "pending" ? "Signed up" : view === "verified" ? "Verified" : "Rejected"}</Th>
                  <Th className="text-right">{view === "verified" ? "" : "Decision"}</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ school, person }) => {
                  const info = school.signupInfo;
                  const phone = info.phone ?? school.phone;
                  const wa = whatsappLink(phone);
                  return (
                    <tr key={school.id} className="align-top hover:bg-paper">
                      <Td>
                        <Link href={`/admin/schools/${school.id}`} className="font-medium text-ink hover:underline">
                          {school.name}
                        </Link>
                        <span className="block fs-13 text-muted">{[school.city, school.state].filter(Boolean).join(", ") || "No area given"}</span>
                      </Td>
                      <Td className="text-body">
                        {person?.name ?? "—"}
                        <span className="block fs-13 text-muted">{[info.role, person?.email].filter(Boolean).join(" · ")}</span>
                      </Td>
                      <Td>
                        {phone ? (
                          <>
                            <span className="tabular whitespace-nowrap text-ink">{displayPhone(phone)}</span>
                            <span className="mt-0.5 flex gap-3 fs-13 font-semibold">
                              <a href={`tel:${phone}`} className="text-blue hover:underline">
                                Call
                              </a>
                              {wa ? (
                                <a href={wa} target="_blank" rel="noopener noreferrer" className="text-blue hover:underline">
                                  WhatsApp
                                </a>
                              ) : null}
                            </span>
                          </>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </Td>
                      <Td className="text-body">{info.students ?? "—"}</Td>
                      <Td className="text-body">{info.heardFrom ?? "—"}</Td>
                      <Td className="text-body">
                        {view === "pending" ? whenTime(school.createdAt) : when(school.verifiedAt)}
                        {view !== "pending" && school.verifiedBy ? <span className="block fs-13 text-muted">by {school.verifiedBy}</span> : null}
                        {view === "rejected" && info.rejectReason ? <span className="block max-w-[220px] fs-13 text-muted">{info.rejectReason}</span> : null}
                      </Td>
                      <Td className="text-right">
                        {view === "verified" ? null : (
                          <span className="inline-flex flex-wrap justify-end gap-2">
                            <VerifyButton schoolId={school.id} schoolName={school.name} />
                            {view === "pending" ? <RejectButton schoolId={school.id} schoolName={school.name} /> : null}
                          </span>
                        )}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </TableCard>
      </PageBody>
    </>
  );
}
