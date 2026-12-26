import Link from "next/link";
import type { RollCallCard } from "../lib/db.ts";
import { explainVote } from "../lib/explain.ts";
import { OFFICIAL_SOURCE } from "../lib/summary-text.ts";
import { formatDate, PartyTable, SourceLink, Tally } from "./parts.tsx";

export function Card({ vote }: { vote: RollCallCard }) {
  return (
    <article>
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
        <p className="muted">
          {vote.status === "pending" ? "Summary pending. " : ""}
          {vote.note}
        </p>
      )}
      {vote.summary && vote.note && <p className="notice">{vote.note}</p>}
      <p>
        <strong>This vote:</strong> {explainVote(vote)}
      </p>
      <Tally vote={vote} />
      <PartyTable vote={vote} />
      <SourceLink vote={vote} />
    </article>
  );
}
