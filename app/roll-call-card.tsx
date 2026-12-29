import Link from "next/link";
import type { RollCallCard } from "../lib/db.ts";
import { explainRollCall } from "../lib/explain.ts";
import { kindLabel } from "../lib/kind.ts";
import { OFFICIAL_SOURCE } from "../lib/summary-text.ts";
import { formatDate, isWaiting, PartyTable, SourceLink, Tally } from "./parts.tsx";

const CHOICE_WORDS = { yes: "voted Yea", no: "voted Nay", present: "voted Present", not_voting: "did not vote" };

/** "Jane Doe voted Nay (most Democrats voted Yea)". */
function MemberChoice({ rollCall, voter }: { rollCall: RollCallCard; voter: string }) {
  const { choice, party } = rollCall.member!;
  const name = party === "R" ? "Republican" : party === "D" ? "Democratic" : null;
  const own = rollCall.parties.find((p) => p.party === name);
  const majority = own && own.yes !== own.no ? (own.yes > own.no ? "yes" : "no") : null;
  const against = majority && (choice === "yes" || choice === "no") && choice !== majority;
  return (
    <p className="choice">
      <strong>
        {voter} {CHOICE_WORDS[choice]}
      </strong>
      {against && ` (most ${name === "Democratic" ? "Democrats" : "Republicans"} voted ${majority === "yes" ? "Yea" : "Nay"})`}
    </p>
  );
}

export function Card({ rollCall, voter }: { rollCall: RollCallCard; voter?: string }) {
  return (
    <article>
      <p className="muted">
        <span className="badge">{kindLabel(rollCall.legisNum, rollCall.isAmendment)}</span>
        {formatDate(rollCall.votedAt)} · Roll call {rollCall.roll} · {rollCall.legisNum}
      </p>
      <h2>
        <Link href={`/roll-calls/${rollCall.id}`}>{rollCall.title}</Link>
      </h2>
      {voter && rollCall.member && <MemberChoice rollCall={rollCall} voter={voter} />}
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
