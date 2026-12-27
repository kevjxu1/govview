/** Fixed wording for what each kind of vote decides, so procedure is never left to the AI. */
export function explainRollCall(rollCall: { question: string; legisNum: string; title: string; isAmendment: boolean }): string {
  const { question, title, isAmendment } = rollCall;
  const fastTrack = "using a fast-track process that limits debate, bars changes from the floor and needs a two-thirds majority";

  if (/objections of the president/i.test(question))
    return "Whether to pass the measure despite the President's veto. This needs a two-thirds majority.";
  if (isAmendment) return "Whether to change a measure by adding this amendment. It was not a vote on passing the measure.";
  if (/suspend the rules/i.test(question)) {
    if (/concur/i.test(question)) return `Whether to agree to the Senate's changes, ${fastTrack}.`;
    if (/agree/i.test(question)) return `Whether to adopt the resolution, ${fastTrack}.`;
    return `Whether to pass the measure, ${fastTrack}.`;
  }
  if (/previous question/i.test(question))
    return "A procedural step: whether to end debate and move to a decision. It does not pass any bill.";
  if (/recommit|motion to commit/i.test(question)) return "Whether to send the measure back to a committee instead of passing it now.";
  if (/table/i.test(question)) return "Whether to set the matter aside, which usually ends work on it.";
  if (/adjourn/i.test(question)) return "Whether to end the day's session.";
  if (/concur/i.test(question)) return "Whether to agree to the Senate's changes.";
  if (/passage/i.test(question)) return "Whether the House should pass the measure.";
  if (/agreeing to the resolution/i.test(question)) {
    return /^providing for (the )?consideration/i.test(title)
      ? "A rule setting how other bills will be debated. It does not pass those bills."
      : "Whether the House should adopt the resolution.";
  }
  return `The question put to the House was "${question}".`;
}

export const needsTwoThirds = (voteType: string) => voteType.startsWith("2/3");
