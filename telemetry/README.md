# Performance reports endpoint

The launcher asks each player once whether it may send a short report after
each play session of 5 minutes or more. Players who say yes send one report
per session: their hardware, their graphics settings and how smoothly the game
ran, plus a random install number that the launcher made. No names, folder
paths, saves or mod lists are ever sent, and the sender's network address is
never stored.

This folder holds the Cloudflare Worker that receives the reports and stores
them in a D1 database.

**The reports are private.** They are for finding problems across hardware.
Never publish them, and never use them as benchmark results.

## What the Worker does

- It accepts only `POST /v1/report`, and refuses any request that carries an
  `Origin` header, so a web page cannot send reports for its visitors.
- It refuses bodies over 8 KB and any report with unknown keys, out-of-range
  numbers or free text in the settings.
- It allows 10 requests an hour from one address. The count lives in the
  Worker's memory and is never written or logged.
- It stores at most 5 reports a day for one install number.
- It stores the date of each report, not the time, and never the address.
- Once a day it deletes reports older than 180 days.

## Setting it up

You need a Cloudflare account and Node.js. The free plan is enough.

1. Install the Cloudflare tool and sign in:

   ```powershell
   npm install -g wrangler
   wrangler login
   ```

2. Create the database. Copy `wrangler.toml.example` to `wrangler.toml`, and
   put the `database_id` that this command prints into it:

   ```powershell
   wrangler d1 create larprtx-reports
   ```

3. Create the table:

   ```powershell
   wrangler d1 execute larprtx-reports --remote --file schema.sql
   ```

4. Deploy the Worker. Wrangler prints its address, such as
   `https://larprtx-reports.<you>.workers.dev`:

   ```powershell
   wrangler deploy
   ```

5. Build the launcher with that address. A launcher built without it never
   asks and never sends:

   ```powershell
   $env:LARPRTX_REPORT_URL = 'https://larprtx-reports.<you>.workers.dev/v1/report'
   ```

   Then run the usual release build in the same window.

## Reading the reports

Use Cloudflare's D1 console, or run queries with Wrangler. For example, the
number of PCs by graphics card over the last 30 days:

```powershell
wrangler d1 execute larprtx-reports --remote --command "SELECT gpu, COUNT(DISTINCT install_id) AS pcs FROM reports WHERE day >= date('now', '-30 days') GROUP BY gpu ORDER BY pcs DESC"
```

Each row's `report` column holds the whole report as JSON, which
`json_extract` reads:

```sql
SELECT launcher, AVG(json_extract(report, '$.session.fpsAvg')) AS fps
FROM reports
WHERE json_extract(report, '$.settings.frameGeneration') IS NOT 'on'
GROUP BY launcher;
```

Reports with frame generation on show more frames than the game draws, so
leave them out when comparing smoothness.

## Tests

```powershell
node --test tests/worker.test.mjs
```
