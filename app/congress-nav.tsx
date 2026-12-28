import Link from "next/link";
import { congressLabel } from "../lib/congress.ts";

/** Chooses among the Congresses that have votes. "All" appears once there is more than one. */
export function CongressNav({
  loaded,
  chosen,
  href,
}: {
  loaded: number[];
  chosen: number | undefined;
  href: (congress: number | "all") => string;
}) {
  if (!loaded.length) return null;
  const choices: (number | "all")[] = loaded.length > 1 ? [...loaded, "all"] : loaded;
  return (
    <nav aria-label="Choose a Congress" className="congresses">
      {choices.map((choice) => (
        <Link key={choice} href={href(choice)} aria-current={choice === (chosen ?? "all") ? "page" : undefined}>
          {choice === "all" ? "All Congresses" : congressLabel(choice)}
        </Link>
      ))}
    </nav>
  );
}
