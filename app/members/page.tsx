import type { Metadata } from "next";
import { chooseCongress } from "../../lib/congress.ts";
import { reader } from "../../lib/roll-call-reader.ts";
import { CongressNav } from "../congress-nav.tsx";
import { MemberSearch } from "../member-search.tsx";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Representatives · GovView" };

export default async function MembersPage({ searchParams }: { searchParams: Promise<{ congress?: string }> }) {
  const asked = (await searchParams).congress;
  const loaded = await reader().congresses();
  const congress = chooseCongress(asked, loaded);
  const members = await reader().members(congress);
  return (
    <>
      <h1>Representatives</h1>
      <CongressNav loaded={loaded} chosen={congress} href={(choice) => `/members?congress=${choice}`} />
      {members.length ? (
        <MemberSearch key={congress ?? "all"} members={members} congress={asked && String(congress ?? "all")} />
      ) : (
        <p className="muted">No representatives yet. Refresh this page in a few minutes.</p>
      )}
    </>
  );
}
