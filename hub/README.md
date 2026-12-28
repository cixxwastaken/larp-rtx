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

3. Create the tables and indexes. The file only uses `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS`, so running it again after an update is safe (it adds what is missing):

   ```
   wrangler d1 execute larprtx-hub --remote --file schema.sql
   ```

   It makes the tables `accounts`, `runs`, `queue` and `modlog`, and the indexes `accounts_joined`, `runs_fps` (the fps-sorted run list and the fastest board), `runs_median` (the "unusual" median per board group and GPU), `runs_key` and `queue_open`. Without `runs_fps` and `runs_median` every public run-list view reads the whole runs table, which uses up D1's free daily reads quickly.

4. Set the two secrets. Neither goes in `wrangler.toml` or in git. Before the first deploy there is no Worker yet: `wrangler secret put` then offers to create it (answer yes; the deploy below then puts the real code in it).

   - `TOKEN_SECRET`: 32 or more random bytes. It signs sign-in challenges and session tokens. Changing it signs everyone out, which the launcher handles by signing in again. One way to make a value (paste it when `wrangler secret put` asks):

     ```
     node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
     ```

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

### Updating a live hub

When an update adds tables (custom names did, on 2026-12-28), run the schema again before deploying. It only adds what is missing and leaves existing data alone:

```
wrangler d1 execute larprtx-hub --remote --file schema.sql
wrangler deploy
```

Do both before shipping a launcher that uses the new routes.

## Launcher builds

A launcher build learns the hub address when it is built, from the `LARPRTX_HUB_URL` environment variable. It must start with `https://`:

In cmd:

```
set LARPRTX_HUB_URL=https://larprtx-hub.<your-subdomain>.workers.dev
```

In PowerShell:

```
$env:LARPRTX_HUB_URL = "https://larprtx-hub.<your-subdomain>.workers.dev"
```

A build without it has no Hub tab, no Settings row and no Post button.

## Moderation

Moderators see the controls in the chat sub-tab: on each message delete, mute for 10 minutes, 1 hour or 1 day, and ban (asks first); on each open report mute and ban; and in the moderator bar slow mode up to 300 seconds, lock, the reports queue, and unban (paste the player's hub ID, the key "Copy my hub ID" gives, or the `target` of the `ban` row in the mod log). These travel over the chat socket and only work for keys in `MOD_KEYS`.

Locking stops chat for every account that joined in the 24 hours before the lock and for anyone who joins while it is on. Unlocking frees them all.

The reports queue and run hiding are HTTP routes, moderator token only (anyone else gets 403):

- `GET /v1/mod/reports` lists open reports, oldest first
- `POST /v1/mod/reports/:id/close`
- `POST /v1/mod/runs/:id/hide` with `{"hidden": true}` or `{"hidden": false}`
- `GET /v1/mod/names` lists open custom-name requests, oldest first, with the player's current name and shared playtime
- `POST /v1/mod/names/:id/approve` gives the player the name they asked for; `POST /v1/mod/names/:id/decline` turns it down. Both take `{"name": "<the name you saw>"}` and answer 409 `changed` if the player has since replaced the request, so a name is never approved unseen
- `POST /v1/mod/name` with `{"key": "<hub ID>", "name": "<name>"}` sets any account's name directly, your own included

### Custom names

A player who shares at least 25 hours of playtime on their profile can ask for a custom name from the Me tab (`POST /v1/me/name-request`). The launcher reports that playtime itself, so check it looks right before approving. A custom name:

- is 3 to 20 characters: letters, digits, `_` and `-`, starting with a letter, no spaces;
- can't look like a generated name (`Letters-123`) or be one of the reserved words (admin, mod, moderator, larprtx, system, hub, deleted);
- is unique ignoring upper and lower case;
- is never given out again once its owner deletes their account or you give them another name.

A player with a custom name can't re-roll. After a decline they can ask again from the next day.

Every moderator action adds one row to the `modlog` table with a date, the moderator's key, the action and its target. No time of day is kept. To read it:

```
wrangler d1 execute larprtx-hub --remote --command "SELECT * FROM modlog ORDER BY id DESC LIMIT 50"
```

## Tests

```
npm test
```

No dependencies to install. `tests/real-sql.test.mjs` runs the real SQL against SQLite (`node:sqlite`, Node 22 or newer).
