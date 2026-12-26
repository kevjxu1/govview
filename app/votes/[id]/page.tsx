import Link from "next/link";
import { notFound } from "next/navigation";
import { getVote } from "../../../lib/db.ts";
import { explainVote } from "../../../lib/explain.ts";
import type { Choice } from "../../../lib/house.ts";
import { OFFICIAL_SOURCE } from "../../../lib/summary-text.ts";
import { formatDate, PartyTable, SourceLink, Tally } from "../../parts.tsx";

export const dynamic = "force-dynamic";

const GROUPS: [Choice, string][] = [
  ["yes", "Voted yea"],
  ["no", "Voted nay"],
  ["present", "Voted present"],
  ["not_voting", "Did not vote"],
];

export default async function VotePage({ params }: { params: Promise<{ id: string }> }) {
  const found = await getVote((await params).id);
  if (!found) notFound();
  const { vote, members } = found;
  const { summary } = vote;

  return (
    <>
      <p>
        <Link href="/">← All votes</Link>
      </p>
      <p className="muted">
        {formatDate(vote.votedAt)} · Roll call {vote.roll} · {vote.legisNum}
      </p>
      <h1>{vote.title}</h1>
      {vote.description && (
        <p>
          <strong>Official description:</strong> {vote.description}
        </p>
      )}
      <p>
        <strong>This vote:</strong> {explainVote(vote)}
      </p>
      <p className="muted">Official question: {vote.question}. Passing the House alone does not make a bill law.</p>
      <Tally vote={vote} />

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
                  : ` from: ${vote.versionLabel}`}
              </span>
            </p>
            {vote.note && <p className="notice">{vote.note}</p>}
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
          <p className="notice">{vote.status === "pending" ? "Summary pending. " : ""}{vote.note}</p>
        )}
        <p>
          <SourceLink vote={vote} />
          {vote.sourceUrl && " · "}
          <a href={`https://clerk.house.gov/Votes/${vote.year}${vote.roll}`} target="_blank" rel="noreferrer">
            Official vote record
          </a>
        </p>
      </section>

      <section>
        <h2>By party</h2>
        <PartyTable vote={vote} />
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
                    {m.name} <span className={`party ${m.party}`}>{m.party}-{m.state}</span>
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
