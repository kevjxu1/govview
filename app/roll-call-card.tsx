import Link from "next/link";
import type { RollCallCard } from "../lib/db.ts";
import { explainRollCall } from "../lib/explain.ts";
import { kindLabel } from "../lib/kind.ts";
import { OFFICIAL_SOURCE } from "../lib/summary-text.ts";
import { formatDate, isWaiting, PartyTable, SourceLink, Tally } from "./parts.tsx";

export function Card({ rollCall }: { rollCall: RollCallCard }) {
  return (
    <article>
      <p className="muted">
        <span className="badge">{kindLabel(rollCall.legisNum, rollCall.isAmendment)}</span>
        {formatDate(rollCall.votedAt)} · Roll call {rollCall.roll} · {rollCall.legisNum}
      </p>
      <h2>
        <Link href={`/votes/${rollCall.id}`}>{rollCall.title}</Link>
      </h2>
      {rollCall.summary ? (
        <p>
          <span className="badge">
            {rollCall.summary.generatedBy === OFFICIAL_SOURCE ? "Official summary" : "AI summary"}
          </span>
          {rollCall.status === "provisional" && <span className="badge warn">Provisional</span>}{" "}
          {rollCall.summary.short}
        </p>
      ) : (
        <p className="muted">
          {isWaiting(rollCall.status) ? "Summary pending. " : ""}
          {rollCall.note}
        </p>
      )}
      {rollCall.summary && rollCall.note && <p className="notice">{rollCall.note}</p>}
      <p>
        <strong>This vote:</strong> {explainRollCall(rollCall)}
      </p>
      <Tally rollCall={rollCall} />
      <PartyTable rollCall={rollCall} />
      <SourceLink rollCall={rollCall} />
    </article>
  );
}
