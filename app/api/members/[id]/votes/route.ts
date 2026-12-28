import { parseCongress } from "../../../../../lib/congress.ts";
import { decodeCursor, parseFilter, parseLimit, parseMemberId, parseSort } from "../../../../../lib/pagination.ts";
import { reader } from "../../../../../lib/roll-call-reader.ts";

export const dynamic = "force-dynamic";

/** GET /api/members/{id}/votes?sort=recent|contested|least-contested&filter=all|missed|against&congress=119&limit=20&cursor=... */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = parseMemberId((await params).id);
  const search = new URL(request.url).searchParams;
  const sort = parseSort(search.get("sort"));
  const filter = parseFilter(search.get("filter"));
  const congress = parseCongress(search.get("congress"));
  const limit = parseLimit(search.get("limit"));
  const text = search.get("cursor");
  const cursor = sort && text !== null ? decodeCursor(sort, text) : undefined;
  if (!sort || !filter || congress === null || !limit || cursor === null) {
    return Response.json({ error: "Invalid sort, filter, congress, limit or cursor." }, { status: 400 });
  }
  if (!id || !(await reader().member(id))) {
    return Response.json({ error: "No such representative." }, { status: 404 });
  }
  return Response.json(await reader().list(sort, limit, cursor, { congress, member: id, filter }));
}
