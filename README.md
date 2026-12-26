# GovView

Plain-language view of the latest and most contested U.S. House votes, to help people hold their elected officials to account.

## What it does

- Lists recent House roll calls (votes recorded name by name), sorted by recency or by how close they were.
- Shows an AI-written summary of each measure, a link to the source text, and totals by party.
- Shows how every member voted.

## How it works

On a schedule, the app:

1. Checks for new roll calls on Congress.gov.
2. Gets each member's vote from the House Clerk.
3. Gets the text of the bill from GovInfo.
4. Summarizes it with an AI model.
5. Saves the results for the website.

Vote counts and names come from official records, not from AI.

## Limitations

- **AI summaries can be wrong.** Check the source text for anything important.
- Some votes, such as those on amendments, have no summary.
- It covers the House only, with no tracking of individual representatives yet.
- It is a prototype and is not affiliated with the U.S. government.

## For developers

See [local setup](DEVELOPMENT.md) and [deployment](infra/README.md).
