import Link from "next/link";
import { chooseCongress } from "../lib/congress.ts";
import { PAGE_SIZE, parseSort } from "../lib/pagination.ts";
import type { Sort } from "../lib/pagination.ts";
import { reader } from "../lib/roll-call-reader.ts";
import { CongressNav } from "./congress-nav.tsx";
import { RollCallList } from "./roll-call-list.tsx";

export const dynamic = "force-dynamic";

const SORTS: Record<Sort, { label: string; heading: string; explanation?: string }> = {
  recent: { label: "Most recent", heading: "Latest House roll calls" },
  contested: {
    label: "Most contested",
    heading: "Most contested House roll calls",
    explanation: "Ordered by how close yea and nay were among the stored votes. ",
  },
  "least-contested": {
    label: "Least contested",
    heading: "Least contested House roll calls",
    explanation: "Ordered by how far apart yea and nay were among the stored votes, widest gap first. ",
  },
};

export default async function Home({ searchParams }: { searchParams: Promise<{ sort?: string; congress?: string }> }) {
  const asked = await searchParams;
  const sort = parseSort(asked.sort ?? null) ?? "recent";
  const loaded = await reader().congresses();
  const congress = chooseCongress(asked.congress, loaded);
  const first = await reader().list(sort, PAGE_SIZE, undefined, { congress });
  const { updated, failed } = await reader().status();
  // Once the reader picks a Congress it stays in the address.
  const address = (to: Sort, from = asked.congress) => {
    const query = new URLSearchParams();
    if (to !== "recent") query.set("sort", to);
    if (from) query.set("congress", from);
    return query.size ? `/?${query}` : "/";
  };

  return (
    <>
      <h1>{SORTS[sort].heading}</h1>
      <CongressNav loaded={loaded} chosen={congress} href={(choice) => address(sort, String(choice))} />
      <nav aria-label="Sort votes">
        {Object.entries(SORTS).map(([value, { label }]) => (
          <Link key={value} href={address(value as Sort)} aria-current={sort === value ? "page" : undefined}>{label}</Link>
        ))}
      </nav>
      <p className="muted">
        {SORTS[sort].explanation}
        {updated
          ? `Last updated ${new Date(updated).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York" })} ET.`
          : "Loading votes for the first time. Refresh this page in a few minutes."}
      </p>
      {failed && (
        <p className="notice">The latest update was incomplete, so some votes may be missing.</p>
      )}
      <RollCallList
        key={`${sort}:${congress}`}
        url={`/api/roll-calls?${new URLSearchParams({ sort, congress: String(congress ?? "all") })}`}
        first={first}
      />
    </>
  );
}
