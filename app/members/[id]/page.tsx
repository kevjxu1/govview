import Link from "next/link";
import { notFound } from "next/navigation";
import { PAGE_SIZE, parseFilter, parseMemberId, parseSort } from "../../../lib/pagination.ts";
import type { Filter, Sort } from "../../../lib/pagination.ts";
import { reader } from "../../../lib/roll-call-reader.ts";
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

/** Leaves the defaults out of the address. */
function address(id: string, sort: Sort, filter: Filter): string {
  const query = new URLSearchParams();
  if (sort !== "recent") query.set("sort", sort);
  if (filter !== "all") query.set("filter", filter);
  return `/members/${id}${query.size ? `?${query}` : ""}`;
}

export default async function MemberPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ sort?: string; filter?: string }>;
}) {
  const id = parseMemberId((await params).id);
  const member = id && (await reader().member(id));
  if (!member) notFound();

  const asked = await searchParams;
  const sort = parseSort(asked.sort ?? null) ?? "recent";
  // Only members of a party can vote against it.
  const independent = member.party !== "R" && member.party !== "D";
  const wanted = parseFilter(asked.filter ?? null) ?? "all";
  const filter = independent && wanted === "against" ? "all" : wanted;
  const first = await reader().list(sort, PAGE_SIZE, undefined, { member: member.id, filter });

  return (
    <>
      <p>
        <Link href="/members">← All representatives</Link>
      </p>
      <div className="profile">
        <MemberPhoto member={member} />
        <div>
          <h1>{member.name}</h1>
          <p>
            <span className={`party ${member.party}`}>{partyName(member.party)}</span> · {placeName(member)}
          </p>
          <p className="muted">
            Based on {member.votes} saved {member.votes === 1 ? "vote" : "votes"} since {formatDate(member.since)}.
            {member.photoCredit && ` ${member.photoCredit}.`}
          </p>
        </div>
      </div>

      <div className="choices">
        <span>Sort</span>
        <nav aria-label="Sort votes">
          {SORTS.map(([value, label]) => (
            <Link key={value} href={address(member.id, value, filter)} aria-current={sort === value ? "page" : undefined}>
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
              <Link key={value} href={address(member.id, sort, value)} aria-current={filter === value ? "page" : undefined}>
                {label}
              </Link>
            ),
          )}
        </nav>
      </div>
      {filter === "against" && (
        <p className="muted">
          Votes where they voted yea and most {partyName(member.party)}s voted nay, or the reverse.
        </p>
      )}
      {independent && <p className="muted">Independents have no party position to compare against.</p>}
      {filter === "missed" && <p className="muted">A missed vote can have a good reason, such as illness.</p>}

      <RollCallList
        key={`${member.id}:${sort}:${filter}`}
        url={`/api/members/${member.id}/votes?${new URLSearchParams({ sort, filter })}`}
        first={first}
        voter={member.name}
      />
    </>
  );
}
