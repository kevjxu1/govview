import Link from "next/link";
import { notFound } from "next/navigation";
import { chooseCongress } from "../../../lib/congress.ts";
import { PAGE_SIZE, parseFilter, parseMemberId, parseSort } from "../../../lib/pagination.ts";
import type { Filter, Sort } from "../../../lib/pagination.ts";
import { reader } from "../../../lib/roll-call-reader.ts";
import { CongressNav } from "../../congress-nav.tsx";
import { MemberPhoto, partyName, placeName } from "../../member-parts.tsx";
import { formatDate } from "../../parts.tsx";
import { RollCallList } from "../../roll-call-list.tsx";

export const dynamic = "force-dynamic";

const SORTS: [Sort, string][] = [
  ["recent", "Most recent"],
  ["contested", "Most contested"],
  ["least-contested", "Least contested"],
];
const FILTERS: [Filter, string][] = [
  ["all", "All votes"],
  ["missed", "Did not vote"],
  ["against", "Against own party"],
];

/** Leaves the defaults out of the address. A chosen Congress stays in it. */
function address(id: string, sort: Sort, filter: Filter, congress: string | undefined): string {
  const query = new URLSearchParams();
  if (sort !== "recent") query.set("sort", sort);
  if (filter !== "all") query.set("filter", filter);
  if (congress) query.set("congress", congress);
  return `/members/${id}${query.size ? `?${query}` : ""}`;
}

export default async function MemberPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ sort?: string; filter?: string; congress?: string }>;
}) {
  const id = parseMemberId((await params).id);
  const member = id && (await reader().member(id));
  if (!member) notFound();

  const asked = await searchParams;
  const sort = parseSort(asked.sort ?? null) ?? "recent";
  const loaded = member.terms.map((term) => term.congress);
  const congress = chooseCongress(asked.congress, loaded);
  const terms = member.terms.filter((term) => !congress || term.congress === congress);
  // Party and state as they were then.
  const { party, state } = terms[0] ?? member;
  const stateName = state === member.state ? member.stateName : state;
  const votes = terms.reduce((sum, term) => sum + term.votes, 0);
  const since = terms.map((term) => term.since).sort()[0];
  // Only members of a party can vote against it.
  const independent = party !== "R" && party !== "D";
  const wanted = parseFilter(asked.filter ?? null) ?? "all";
  const filter = independent && wanted === "against" ? "all" : wanted;
  const first = await reader().list(sort, PAGE_SIZE, undefined, { congress, member: member.id, filter });

  return (
    <>
      <p>
        <Link href={asked.congress ? `/members?congress=${asked.congress}` : "/members"}>← All representatives</Link>
      </p>
      <div className="profile">
        <MemberPhoto member={member} />
        <div>
          <h1>{member.name}</h1>
          <p>
            <span className={`party ${party}`}>{partyName(party)}</span> ·{" "}
            {placeName({ ...member, state, stateName })}
          </p>
          <p className="muted">
            Based on {votes} saved {votes === 1 ? "vote" : "votes"}
            {since && ` since ${formatDate(since)}`}.{member.photoCredit && ` ${member.photoCredit}.`}
          </p>
        </div>
      </div>

      <CongressNav
        loaded={loaded}
        chosen={congress}
        href={(choice) => address(member.id, sort, filter, String(choice))}
      />
      <div className="choices">
        <span>Sort</span>
        <nav aria-label="Sort votes">
          {SORTS.map(([value, label]) => (
            <Link
              key={value}
              href={address(member.id, value, filter, asked.congress)}
              aria-current={sort === value ? "page" : undefined}
            >
              {label}
            </Link>
          ))}
        </nav>
        <span>Show</span>
        <nav aria-label="Filter votes">
          {FILTERS.map(([value, label]) =>
            independent && value === "against" ? (
              <span key={value} className="disabled" aria-disabled="true">
                {label}
              </span>
            ) : (
              <Link
                key={value}
                href={address(member.id, sort, value, asked.congress)}
                aria-current={filter === value ? "page" : undefined}
              >
                {label}
              </Link>
            ),
          )}
        </nav>
      </div>
      {filter === "against" && (
        <p className="muted">
          Votes where they voted yea and most {partyName(party)}s voted nay, or the reverse.
        </p>
      )}
      {independent && <p className="muted">Independents have no party position to compare against.</p>}
      {filter === "missed" && <p className="muted">A missed vote can have a good reason, such as illness.</p>}

      <RollCallList
        key={`${member.id}:${congress}:${sort}:${filter}`}
        url={`/api/members/${member.id}/votes?${new URLSearchParams({ sort, filter, congress: String(congress ?? "all") })}`}
        first={first}
        voter={member.name}
      />
    </>
  );
}
