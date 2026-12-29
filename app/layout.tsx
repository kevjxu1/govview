import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "GovView",
  description: "Plain-language view of the latest and most contested U.S. House votes.",
  // Keeps the prototype's unreviewed summaries out of search results.
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header>
          <Link href="/" className="brand">GovView</Link>
          <nav aria-label="Main">
            <Link href="/">Roll Calls</Link>
            <Link href="/members">Representatives</Link>
          </nav>
          <span>Currently covering U.S. House votes</span>
        </header>
        <main>{children}</main>
        <footer>
          Prototype. Not affiliated with the U.S. government. Vote records come from the House Clerk and bill text from
          GovInfo. Summaries are written by AI and can be wrong, so check the source text.
        </footer>
      </body>
    </html>
  );
}
