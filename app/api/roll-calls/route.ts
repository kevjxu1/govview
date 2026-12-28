import { parseCongress } from "../../../lib/congress.ts";
import { decodeCursor, parseLimit, parseSort } from "../../../lib/pagination.ts";
import { reader } from "../../../lib/roll-call-reader.ts";

export const dynamic = "force-dynamic";

/** GET /api/roll-calls?sort=recent|contested|least-contested&congress=119&limit=20&cursor=... */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const sort = parseSort(params.get("sort"));
  const congress = parseCongress(params.get("congress"));
  const limit = parseLimit(params.get("limit"));
  const text = params.get("cursor");
  const cursor = sort && text !== null ? decodeCursor(sort, text) : undefined;
  if (!sort || congress === null || !limit || cursor === null) {
    return Response.json({ error: "Invalid sort, congress, limit or cursor." }, { status: 400 });
  }
  return Response.json(await reader().list(sort, limit, cursor, { congress }));
}
