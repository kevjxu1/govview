import type { RollCallCard } from "../lib/db.ts";
import { needsTwoThirds } from "../lib/explain.ts";

export const formatDate = (value: string) =>
  new Date(`${value.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });

export function Tally({ vote }: { vote: RollCallCard }) {
  return (
    <div className="tally">
      <span className="yes">Yea {vote.yes}</span>
      <span className="no">Nay {vote.no}</span>
      <span className="result">{vote.result}</span>
      {needsTwoThirds(vote.voteType) && <span className="badge">Needed two-thirds</span>}
    </div>
  );
}

export function PartyTable({ vote }: { vote: RollCallCard }) {
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">Party</th>
          <th scope="col">Yea</th>
          <th scope="col">Nay</th>
          <th scope="col">Present</th>
          <th scope="col">Did not vote</th>
        </tr>
      </thead>
      <tbody>
        {vote.parties
          .filter((p) => p.yes + p.no + p.present + p.notVoting > 0)
          .map((p) => (
            <tr key={p.party}>
              <th scope="row">{p.party}</th>
              <td>{p.yes}</td>
              <td>{p.no}</td>
              <td>{p.present}</td>
              <td>{p.notVoting}</td>
            </tr>
          ))}
      </tbody>
    </table>
  );
}

export function SourceLink({ vote }: { vote: RollCallCard }) {
  if (!vote.sourceUrl) return null;
  return (
    <a href={vote.sourceUrl} target="_blank" rel="noreferrer">
      {vote.versionLabel ? "Read the source text" : "Bill page on Congress.gov"}
    </a>
  );
}
