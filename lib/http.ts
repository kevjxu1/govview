export async function fetchText(
  url: string,
  { allow404 = false, headers = {} }: { allow404?: boolean; headers?: Record<string, string> } = {},
): Promise<string | null> {
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(60_000),
    headers: { "User-Agent": "GovView prototype", ...headers },
  });
  if (allow404 && response.status === 404) return null;
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  return response.text();
}
