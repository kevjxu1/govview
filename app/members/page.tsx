import type { Metadata } from "next";
import { reader } from "../../lib/roll-call-reader.ts";
import { MemberSearch } from "../member-search.tsx";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Representatives · GovView" };

export default async function MembersPage() {
  const members = await reader().members();
  return (
    <>
      <h1>Representatives</h1>
      {members.length ? (
        <MemberSearch members={members} />
      ) : (
        <p className="muted">No representatives yet. Refresh this page in a few minutes.</p>
      )}
    </>
  );
}
