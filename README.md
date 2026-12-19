# Options Scenario Lab, hosted version

`index.html` is the whole app (one file). Put it on any static host.

## One-time setup
1. **Host it.** Easiest: put `index.html` in a GitHub repository, then connect the repository to Netlify, Vercel, Cloudflare Pages or GitHub Pages (all free). Each push then redeploys in about a minute. No repository? Drag the file into Netlify's "deploy manually" page.
2. **Tell Supabase the site address** (needed for the sign-up confirmation email). In the Supabase dashboard for the project: Authentication, URL Configuration. Set "Site URL" to the hosted address and add it under "Redirect URLs".
3. Open the site, create an account, paste an Alpha Vantage key into the Account box. Each person uses their own key and sees only their own saved data.

## Updating
Update the artifact source, then run `python3 build_hosted.py leap-lab.artifact-source.html index.html` and redeploy `index.html`.

## What was set up in Supabase
Project "alanfoosh's Project", new table `options_lab_user_data` (one row per user: key, saved tickers, watch list, cost basis) with row-level security so each person can read and write only their own row. The project's other tables are untouched.

## Known limits
- Signed in, each person's Alpha Vantage key is stored only in their own account row (only they can read it), not in the browser. Signed out, it stays in the browser.
- Not yet verified against the live Alpha Vantage web API from a hosted address: the options call with an `expiration` filter. The page filters by expiry itself if Alpha Vantage returns every expiry.
- A free Alpha Vantage key cannot read historical options or adjusted prices.

## Cloudflare Worker version (invite codes, as in Holdings Hub and Where2Park)
Runs side by side with the GitHub Pages version above, which is unchanged (the root `index.html` keeps its Supabase sign-in).
- `public/index.html`: the page, built with `python3 build_hosted.py --worker leap-lab.artifact-source.html public/index.html <version>`.
  Rebuild both pages after each artifact change.
- `public/admin.html`: make, pause and cancel invite codes, remove devices, import data from the old app.
- `src/worker.js`, `src/access.js`: the API. Each code's saved data (key, tickers, watch list, cost basis, bought options) is KV `data:<CODE>`.
- One-time setup: in Cloudflare, Workers & Pages, Create, Import a repository, pick this repo (Workers Builds; deploy command `npx wrangler deploy`).
  Then add the secret `ADMIN_KEY` (12+ characters) under the Worker's Settings, Variables and Secrets.
- Moving people over: on /admin create a code per person and paste their migration token (Supabase table
  `options_lab_migration`, valid to 2027-03-31, reusable, so you can import again just before switching).
- Retiring the old version later: turn off GitHub Pages, then drop `options_lab_migration`, `options_lab_export` and `options_lab_user_data` in Supabase.
