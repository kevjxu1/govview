"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Page } from "../lib/db.ts";
import { PAGE_SIZE } from "../lib/pagination.ts";
import { Card } from "./roll-call-card.tsx";

// Lasts as long as the browser tab, so coming back to the list keeps what was already loaded.
const remembered = new Map<string, { firstIds: string; page: Page }>();

/**
 * Shows the first page from the server and loads the following ones from `url` as the reader nears the end.
 * `voter` names the representative on their own page.
 */
export function RollCallList({ url, first, voter }: { url: string; first: Page; voter?: string }) {
  const firstIds = first.items.map((item) => item.id).join();
  const [page, setPage] = useState<Page>(() => {
    const saved = remembered.get(url);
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
      const [path, query] = url.split("?");
      const params = new URLSearchParams(query);
      params.set("limit", String(PAGE_SIZE));
      params.set("cursor", page.nextCursor);
      const response = await fetch(`${path}?${params}`);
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
  }, [url, page.nextCursor]);

  useEffect(() => {
    remembered.set(url, { firstIds, page });
  }, [url, firstIds, page]);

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
        <Card key={rollCall.id} rollCall={rollCall} voter={voter} />
      ))}
      <div ref={end} />
      <p className="muted" role="status">
        {loading && "Loading more…"}
        {failed && "Couldn't load more."}
        {!page.nextCursor && (page.items.length > 0 ? "You've reached the end." : "No votes match.")}
      </p>
      {page.nextCursor && !loading && (
        <button type="button" onClick={() => void loadMore()}>
          {failed ? "Try again" : "Load more"}
        </button>
      )}
    </>
  );
}
