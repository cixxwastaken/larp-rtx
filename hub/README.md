# larprtx-hub Worker

The server for the launcher's Hub page: device-key accounts, profiles, posted VIrage runs, leaderboards and one live chat room.
It shares nothing with the performance-report Worker in `../telemetry/` (own database, own secrets, no common code).

Deploying is the owner's job. Nothing here is run for you, and no step below should be run without the owner's go-ahead.

## One-time setup

Run these from this folder (`hub/`).

1. Copy the config and keep your copy out of git:

   ```
   copy wrangler.toml.example wrangler.toml
   ```

2. Create the database and put the `database_id` it prints into `wrangler.toml`:

   ```
   wrangler d1 create larprtx-hub
   ```

3. Create the tables. The file only uses `CREATE TABLE IF NOT EXISTS`, so running it again after an update is safe:

   ```
   wrangler d1 execute larprtx-hub --remote --file schema.sql
   ```

4. Set the two secrets. Neither goes in `wrangler.toml` or in git.

   - `TOKEN_SECRET`: 32 or more random bytes. It signs sign-in challenges and session tokens. Changing it signs everyone out, which the launcher handles by signing in again.

     ```
     wrangler secret put TOKEN_SECRET
     ```

   - `MOD_KEYS`: the moderators' public keys, comma separated, no spaces needed.

     ```
     wrangler secret put MOD_KEYS
     ```

   To find your own key, open the launcher, then Settings, then Hub account, then "Copy my hub ID". Paste it as the value. A moderator needs to have joined the hub first.

## Deploy

```
wrangler deploy
```

The Worker must be deployed before a launcher that has a hub address ships. The first deploy also creates the `ChatRoom` Durable Object (migration `v1`).

Request logs stay off (`[observability] enabled = false`); the Worker never logs.

## Launcher builds

A launcher build learns the hub address when it is built, from the `LARPRTX_HUB_URL` environment variable. It must start with `https://`:

```
set LARPRTX_HUB_URL=https://larprtx-hub.<your-subdomain>.workers.dev
```

A build without it has no Hub tab, no Settings row and no Post button.

## Moderation

Moderators see the controls in the chat sub-tab (delete, mute for 10 minutes, 1 hour or 1 day, ban, unban, slow mode up to 300 seconds, lock). These travel over the chat socket and only work for keys in `MOD_KEYS`.

Locking stops chat for every account that joined in the 24 hours before the lock and for anyone who joins while it is on. Unlocking frees them all.

The reports queue and run hiding are HTTP routes, moderator token only (anyone else gets 403):

- `GET /v1/mod/reports` lists open reports, oldest first
- `POST /v1/mod/reports/:id/close`
- `POST /v1/mod/runs/:id/hide` with `{"hidden": true}` or `{"hidden": false}`

Every moderator action adds one row to the `modlog` table with a date, the moderator's key, the action and its target. No time of day is kept. To read it:

```
wrangler d1 execute larprtx-hub --remote --command "SELECT * FROM modlog ORDER BY id DESC LIMIT 50"
```

## Tests

```
npm test
```

No dependencies to install. `tests/real-sql.test.mjs` runs the real SQL against SQLite (`node:sqlite`, Node 22 or newer).
