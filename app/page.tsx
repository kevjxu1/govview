import Link from "next/link";
import { PAGE_SIZE } from "../lib/pagination.ts";
import { reader } from "../lib/roll-call-reader.ts";
import { RollCallList } from "./roll-call-list.tsx";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: Promise<{ sort?: string }> }) {
  const sort = (await searchParams).sort === "contested" ? "contested" : "recent";
  const first = await reader().list(sort, PAGE_SIZE);
  const { updated, failed } = await reader().status();

  return (
    <>
      <h1>{sort === "contested" ? "Most contested House votes" : "Latest House votes"}</h1>
      <nav aria-label="Sort votes">
        <Link href="/" aria-current={sort === "recent" ? "page" : undefined}>Most recent</Link>
        <Link href="/?sort=contested" aria-current={sort === "contested" ? "page" : undefined}>Most contested</Link>
      </nav>
      <p className="muted">
        {sort === "contested" && "Ordered by how close yea and nay were among the stored votes. "}
        {updated
          ? `Last updated ${new Date(updated).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York" })} ET.`
          : "Loading votes for the first time. Refresh this page in a few minutes."}
      </p>
      {failed && (
        <p className="notice">The latest update was incomplete, so some votes may be missing.</p>
      )}
      <RollCallList key={sort} sort={sort} first={first} />
    </>
  );
}
