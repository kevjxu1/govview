import type { Member } from "../lib/db.ts";

const PARTIES: Record<string, string> = { R: "Republican", D: "Democrat", I: "Independent" };

export const partyName = (code: string) => PARTIES[code] ?? code;

// States with a single seat, and territories with a single delegate, have no district number.
export const placeName = (m: Member) => {
  const state = m.stateName ?? m.state;
  return m.district ? `${state}, District ${m.district}` : state;
};

export function MemberPhoto({ member }: { member: Member }) {
  if (!member.photoUrl) return <span className="photo" aria-hidden="true" />;
  // Served by Congress.gov; the address of this site is not passed along.
  return <img className="photo" src={member.photoUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />;
}
