# GovView

Plain-language view of the latest and most contested U.S. House votes, to help people hold their elected officials to account.

## What it does

- Lists recent House roll calls (votes recorded name by name), sorted by recency or by how close they were.
- Shows an AI-written summary of each measure or amendment, a link to the source text, and totals by party.
- Labels each vote as an amendment, bill or resolution.
- Shows how every member voted.
- Has a page for each representative: their votes sorted by date or closeness, and filtered to missed votes or votes against their own party.
- Narrows the lists to one Congress.

## How it works

On a schedule, the app:

1. Checks for new roll calls on Congress.gov.
2. Gets each member's vote from the House Clerk.
3. Gets the text of the bill from GovInfo, plus the amendment's text for a vote on an amendment.
4. Summarizes it with an AI model.
5. Saves the results for the website.

Vote counts and names come from official records, not from AI.

## Limitations

- **AI summaries can be wrong.** Check the source text for anything important.
- Some votes, such as motions to adjourn, have no summary. Some amendments are summarized without the bill or from their official description; the page says so.
- It covers the House only.
- A representative's record includes only the votes saved so far.
- It is a prototype and is not affiliated with the U.S. government.

## For developers

See [local setup](DEVELOPMENT.md) and [deployment](infra/README.md).
