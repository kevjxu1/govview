/** Keeps the list of representatives, with names, districts and photos from Congress.gov. */
import {
  fillMemberCongresses,
  getMeta,
  membersMissingProfiles,
  savedCongresses,
  saveProfiles,
  setMeta,
} from "./db.ts";
import type { Profile } from "./db.ts";
import { congressApi } from "./house.ts";

const PAGE_SIZE = 250;
const FILLED = "members_filled";

/** Turns "Carter, Earl L. \"Buddy\", Jr." into "Earl L. \"Buddy\" Carter, Jr.". */
export function displayName(sortName: string): string {
  const [last, first, ...suffix] = sortName.split(",").map((part) => part.trim());
  if (!first) return sortName;
  const tail = first.match(/\s+(Jr\.|Sr\.|I{2,3}|IV)$/)?.[1];
  const given = tail ? first.slice(0, -tail.length).trim() : first;
  return [`${given} ${last}`, ...suffix, tail].filter(Boolean).join(", ");
}

export function toProfile(member: any): Profile {
  return {
    id: member.bioguideId,
    name: displayName(member.name),
    sortName: member.name,
    stateName: member.state ?? null,
    district: member.district ?? null,
    photoUrl: member.depiction?.imageUrl ?? null,
    photoCredit: member.depiction?.attribution?.replace(/<[^>]+>/g, "") ?? null,
  };
}

async function fillFromSavedVotes(): Promise<void> {
  if (await getMeta(FILLED)) return;
  await fillMemberCongresses();
  await setMeta(FILLED, new Date().toISOString());
}

export async function refreshMembers(): Promise<void> {
  await fillFromSavedVotes();
  // Oldest first, so the newest details win.
  for (const congress of (await savedCongresses()).reverse()) {
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const data = await congressApi(`member/congress/${congress}?limit=${PAGE_SIZE}&offset=${offset}`);
      await saveProfiles((data.members ?? []).map(toProfile));
      if (!data.pagination?.next) break;
    }
  }
}

/** Run at startup, so a new release doesn't wait for the next refresh to show representatives. */
export async function ensureMembers(): Promise<void> {
  await fillFromSavedVotes();
  if (await membersMissingProfiles()) await refreshMembers();
}
