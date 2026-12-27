"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Page } from "../lib/db.ts";
import { PAGE_SIZE } from "../lib/pagination.ts";
import type { Sort } from "../lib/pagination.ts";
import { Card } from "./roll-call-card.tsx";

// Lasts as long as the browser tab, so coming back to the list keeps what was already loaded.
const remembered = new Map<Sort, { firstIds: string; page: Page }>();

/** Shows the first page from the server and loads the following ones as the reader nears the end. */
export function RollCallList({ sort, first }: { sort: Sort; first: Page }) {
  const firstIds = first.items.map((item) => item.id).join();
  const [page, setPage] = useState<Page>(() => {
    const saved = remembered.get(sort);
    if (saved?.firstIds !== firstIds) return first;
    return { ...saved.page, items: [...first.items, ...saved.page.items.slice(first.items.length)] };
  });
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const end = useRef<HTMLDivElement>(null);

  const loadMore = useCallback(async () => {
    if (busy.current || !page.nextCursor) return;
    busy.current = true;
    setLoading(true);
    setFailed(false);
    try {
      const params = new URLSearchParams({ sort, limit: String(PAGE_SIZE), cursor: page.nextCursor });
      const response = await fetch(`/api/roll-calls?${params}`);
      if (!response.ok) throw new Error(`Request failed with ${response.status}`);
      const next: Page = await response.json();
      setPage((current) => {
        const seen = new Set(current.items.map((item) => item.id));
        const added = next.items.filter((item) => !seen.has(item.id));
        return { items: [...current.items, ...added], nextCursor: next.nextCursor };
      });
    } catch {
      setFailed(true);
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [sort, page.nextCursor]);

  useEffect(() => {
    remembered.set(sort, { firstIds, page });
  }, [sort, firstIds, page]);

  // A failed load waits for the button instead of retrying on every scroll.
  useEffect(() => {
    if (!page.nextCursor || failed) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) void loadMore();
      },
      { rootMargin: "600px" },
    );
    observer.observe(end.current!);
    return () => observer.disconnect();
  }, [page.nextCursor, failed, loadMore]);

  return (
    <>
      {page.items.map((rollCall) => (
        <Card key={rollCall.id} rollCall={rollCall} />
      ))}
      <div ref={end} />
      <p className="muted" role="status">
        {loading && "Loading more…"}
        {failed && "Couldn't load more."}
        {!page.nextCursor && page.items.length > 0 && "You've reached the end."}
      </p>
      {page.nextCursor && !loading && (
        <button type="button" onClick={() => void loadMore()}>
          {failed ? "Try again" : "Load more"}
        </button>
      )}
    </>
  );
}
