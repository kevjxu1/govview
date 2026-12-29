/** @type {import("next").NextConfig} */
export default {
  // Roll call pages used to live under /votes, so old bookmarks and shared links still work.
  redirects: async () => [{ source: "/votes/:id", destination: "/roll-calls/:id", permanent: true }],
};
