import Link from "next/link";
import { notFound } from "next/navigation";
import { explainRollCall } from "../../../lib/explain.ts";
import { kindLabel } from "../../../lib/kind.ts";
import { reader } from "../../../lib/roll-call-reader.ts";
import { OFFICIAL_SOURCE } from "../../../lib/summary-text.ts";
import { formatDate, isWaiting, PartyTable, SourceLink, Tally } from "../../parts.tsx";

export const dynamic = "force-dynamic";

export default async function RollCallPage({ params }: { params: Promise<{ id: string }> }) {
  const rollCall = await reader().detail((await params).id);
  if (!rollCall) notFound();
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
    </>
  );
}
