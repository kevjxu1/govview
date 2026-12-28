"use client";

import Link from "next/link";
import { useState } from "react";
import type { Member } from "../lib/db.ts";
import { MemberPhoto, placeName, partyName } from "./member-parts.tsx";

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The list of representatives, narrowed as the reader types a name or picks a state. */
export function MemberSearch({ members, congress }: { members: Member[]; congress?: string }) {
  const [name, setName] = useState("");
  const [state, setState] = useState("");
  const states = [...new Map(members.map((m) => [m.state, m.stateName ?? m.state]))].sort((a, b) =>
    a[1].localeCompare(b[1], "en"),
  );
  const wanted = plain(name.trim());
  const shown = members.filter(
    (m) => (!state || m.state === state) && (plain(m.name).includes(wanted) || plain(m.sortName).includes(wanted)),
  );

  return (
    <>
      <div className="search">
        <label>
          Name
          <input type="search" value={name} onChange={(e) => setName(e.target.value)} placeholder="Search by name" />
        </label>
        <label>
          State
          <select value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">All states</option>
            {states.map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="muted" role="status">
        {shown.length} {shown.length === 1 ? "representative" : "representatives"}
      </p>
      <ul className="directory">
        {shown.map((m) => (
          <li key={m.id}>
            <Link href={`/members/${m.id}${congress ? `?congress=${congress}` : ""}`} prefetch={false}>
              <MemberPhoto member={m} />
              <span>
                <strong>{m.name}</strong>
                <span className="muted">
                  <span className={`party ${m.party}`}>{partyName(m.party)}</span> · {placeName(m)}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
