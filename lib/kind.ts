/** What a roll call is about, from the Clerk's number such as "H J RES 5". Used by the server and the browser. */

export const MEASURE_NAMES: Record<string, string> = {
  hr: "H.R.",
  s: "S.",
  hjres: "H.J.Res.",
  sjres: "S.J.Res.",
  hconres: "H.Con.Res.",
  sconres: "S.Con.Res.",
  hres: "H.Res.",
  sres: "S.Res.",
};

function measure(legisNum: string) {
  const match = legisNum.replace(/[\s.]/g, "").toLowerCase().match(/^([a-z]+)(\d+)$/);
  return match && Object.hasOwn(MEASURE_NAMES, match[1]!) ? { type: match[1]!, number: match[2]! } : null;
}

/** "H.R. 7567" from "H R 7567". */
export function measureName(legisNum: string): string {
  const found = measure(legisNum);
  return found ? `${MEASURE_NAMES[found.type]} ${found.number}` : legisNum;
}

export function kindLabel(legisNum: string, isAmendment: boolean): string {
  const type = measure(legisNum)?.type;
  if (isAmendment) return type ? `Amendment to ${measureName(legisNum)}` : "Amendment";
  if (type === "hr" || type === "s") return "Bill";
  if (type === "hjres" || type === "sjres") return "Joint resolution (can become law)";
  return type ? "Resolution (does not become law)" : "Other";
}
