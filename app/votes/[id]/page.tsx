import Link from "next/link";
import { notFound } from "next/navigation";
import { explainRollCall } from "../../../lib/explain.ts";
import type { Choice } from "../../../lib/house.ts";
import { kindLabel } from "../../../lib/kind.ts";
import { reader } from "../../../lib/roll-call-reader.ts";
import { OFFICIAL_SOURCE } from "../../../lib/summary-text.ts";
import { formatDate, isWaiting, PartyTable, SourceLink, Tally } from "../../parts.tsx";

export const dynamic = "force-dynamic";

const GROUPS: [Choice, string][] = [
  ["yes", "Voted yea"],
  ["no", "Voted nay"],
  ["present", "Voted present"],
  ["not_voting", "Did not vote"],
];

export default async function RollCallPage({ params }: { params: Promise<{ id: string }> }) {
  const found = await reader().detail((await params).id);
  if (!found) notFound();
  const { rollCall, members } = found;
  const { summary } = rollCall;

  return (
    <>
      <p>
        <Link href="/">← All votes</Link>
      </p>
      <p className="muted">
        <span className="badge">{kindLabel(rollCall.legisNum, rollCall.isAmendment)}</span>
        {formatDate(rollCall.votedAt)} · Roll call {rollCall.roll} · {rollCall.legisNum}
      </p>
      <h1>{rollCall.title}</h1>
      <p>
        <strong>This vote:</strong> {explainRollCall(rollCall)}
      </p>
      {rollCall.isAmendment && (
        <p className="notice">A yea on this amendment is not a yea on the bill.</p>
      )}
      <p className="muted">Official question: {rollCall.question}. Passing the House alone does not make a bill law.</p>
      <Tally rollCall={rollCall} />

      <section>
        <h2>Summary</h2>
        {summary ? (
          <>
            <p>
              <span className="badge">
                {summary.generatedBy === OFFICIAL_SOURCE ? `Official, by the ${OFFICIAL_SOURCE}` : "Written by AI"}
              </span>
              <span className="muted">
                {summary.generatedBy === OFFICIAL_SOURCE
                  ? ` Describes the bill at this stage: ${summary.officialStage}`
                  : ` from: ${rollCall.versionLabel}`}
              </span>
            </p>
            {rollCall.note && <p className="notice">{rollCall.note}</p>}
            {summary.paragraphs.map((paragraph, i) => (
              <p key={i}>{paragraph}</p>
            ))}
            {summary.keyPoints.length > 0 && (
              <>
                <h3>Main provisions</h3>
                <ul>
                  {summary.keyPoints.map((point, i) => (
                    <li key={i}>{point}</li>
                  ))}
                </ul>
              </>
            )}
            {summary.whoItAffects && (
              <>
                <h3>Who it affects</h3>
                <p>{summary.whoItAffects}</p>
              </>
            )}
          </>
        ) : (
          <p className="notice">{isWaiting(rollCall.status) ? "Summary pending. " : ""}{rollCall.note}</p>
        )}
        <p>
          <SourceLink rollCall={rollCall} />
          {rollCall.sourceUrl && " · "}
          <a href={`https://clerk.house.gov/Votes/${rollCall.year}${rollCall.roll}`} target="_blank" rel="noreferrer">
            Official vote record
          </a>
        </p>
      </section>

      <section>
        <h2>By party</h2>
        <PartyTable rollCall={rollCall} />
      </section>

      <section>
        <h2>How each member voted</h2>
        <p className="muted">D is Democrat, R is Republican, I is Independent.</p>
        {GROUPS.map(([choice, label]) => {
          const group = members.filter((m) => m.choice === choice);
          if (!group.length) return null;
          return (
            <div key={choice}>
              <h3>
                {label} ({group.length})
              </h3>
              <ul className="members">
                {group.map((m) => (
                  <li key={m.id}>
                    <Link href={`/members/${m.id}`} prefetch={false}>
                      {m.name}
                    </Link>{" "}
                    <span className={`party ${m.party}`}>{m.party}-{m.state}</span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </section>
    </>
  );
}
