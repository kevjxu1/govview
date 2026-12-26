import Link from "next/link";
import { getMeta, listVotes } from "../lib/db.ts";
import { explainVote } from "../lib/explain.ts";
import { OFFICIAL_SOURCE } from "../lib/summary-text.ts";
import { formatDate, PartyTable, SourceLink, Tally } from "./parts.tsx";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: Promise<{ sort?: string }> }) {
  const sort = (await searchParams).sort === "contested" ? "contested" : "recent";
  const votes = await listVotes(sort);
  const updated = await getMeta("last_refresh");
  const failed = await getMeta("last_error");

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
      {votes.map((vote) => (
        <article key={vote.id}>
          <p className="muted">
            {formatDate(vote.votedAt)} · Roll call {vote.roll} · {vote.legisNum}
          </p>
          <h2>
            <Link href={`/votes/${vote.id}`}>{vote.title}</Link>
          </h2>
          {vote.summary ? (
            <p>
              <span className="badge">
                {vote.summary.generatedBy === OFFICIAL_SOURCE ? "Official summary" : "AI summary"}
              </span>
              {vote.status === "provisional" && <span className="badge warn">Provisional</span>} {vote.summary.short}
            </p>
          ) : (
            <p className="muted">{vote.status === "pending" ? "Summary pending. " : ""}{vote.note}</p>
          )}
          {vote.summary && vote.note && <p className="notice">{vote.note}</p>}
          <p>
            <strong>This vote:</strong> {explainVote(vote)}
          </p>
          <Tally vote={vote} />
          <PartyTable vote={vote} />
          <SourceLink vote={vote} />
        </article>
      ))}
    </>
  );
}
