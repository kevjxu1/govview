import type { RollCallCard } from "../lib/db.ts";
import { needsTwoThirds } from "../lib/explain.ts";

export const formatDate = (value: string) =>
  new Date(`${value.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });

export const isWaiting = (status: string) => status === "pending" || status === "queued";

export function Tally({ rollCall }: { rollCall: RollCallCard }) {
  return (
    <div className="tally">
      <span className="yes">Yea {rollCall.yes}</span>
      <span className="no">Nay {rollCall.no}</span>
      <span className="result">{rollCall.result}</span>
      {needsTwoThirds(rollCall.voteType) && <span className="badge">Needed two-thirds</span>}
    </div>
  );
}

export function PartyTable({ rollCall }: { rollCall: RollCallCard }) {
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
        {rollCall.parties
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

export function SourceLink({ rollCall }: { rollCall: RollCallCard }) {
  if (!rollCall.sourceUrl) return null;
  return (
    <a href={rollCall.sourceUrl} target="_blank" rel="noreferrer">
      {rollCall.versionLabel ? "Read the source text" : "Bill page on Congress.gov"}
    </a>
  );
}
