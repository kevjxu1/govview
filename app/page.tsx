import Link from "next/link";
import { PAGE_SIZE, parseSort } from "../lib/pagination.ts";
import type { Sort } from "../lib/pagination.ts";
import { reader } from "../lib/roll-call-reader.ts";
import { RollCallList } from "./roll-call-list.tsx";

export const dynamic = "force-dynamic";

const SORTS: Record<Sort, { href: string; label: string; heading: string; explanation?: string }> = {
  recent: { href: "/", label: "Most recent", heading: "Latest House votes" },
  contested: {
    href: "/?sort=contested",
    label: "Most contested",
    heading: "Most contested House votes",
    explanation: "Ordered by how close yea and nay were among the stored votes. ",
  },
  "least-contested": {
    href: "/?sort=least-contested",
    label: "Least contested",
    heading: "Least contested House votes",
    explanation: "Ordered by how far apart yea and nay were among the stored votes, widest gap first. ",
  },
};

export default async function Home({ searchParams }: { searchParams: Promise<{ sort?: string }> }) {
  const sort = parseSort((await searchParams).sort ?? null) ?? "recent";
  const first = await reader().list(sort, PAGE_SIZE);
  const { updated, failed } = await reader().status();

  return (
    <>
      <h1>{SORTS[sort].heading}</h1>
      <nav aria-label="Sort votes">
        {Object.entries(SORTS).map(([value, { href, label }]) => (
          <Link key={value} href={href} aria-current={sort === value ? "page" : undefined}>{label}</Link>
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
      <RollCallList key={sort} url={`/api/roll-calls?sort=${sort}`} first={first} />
    </>
  );
}
