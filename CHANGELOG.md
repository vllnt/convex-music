# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.1] - 2026-12-02

### Changed

- Internal: the privacy check gives the same result on macOS as on Linux (unsupported pattern
  forms are refused instead of silently missing), its scripts run on macOS bash 3.2, and CI fails
  red on an invalid private-pattern secret line. No effect on the published package.
- Internal: the dev-only minimatch override moves to 11.0.9 (fixes GHSA-cf2h-pxjq-68xw in dev
  tooling; the published package is unchanged).

### Fixed

- Spotify playlists: the track list is read from `items` / `item`, the names Spotify uses since
  February 2026 (Development Mode apps), as well as the older `tracks` / `track`. A playlist
  answer with no track list (Spotify sends only metadata for playlists the user does not own) is
  stored as partial (`membershipComplete: false`, earlier tracks kept) instead of an empty,
  complete playlist.
- Spotify track lookups: when the batch `GET /tracks?ids=` answers 403 (removed for Development
  Mode apps), each track is looked up with `GET /tracks/{id}`, so `importAlbum`, album sources
  and playlist lookups no longer fail with a Spotify 403.
- `importArtist` with `tracks: "all"` (or `"top"`) now looks up tracks that have no ISRC, like
  album and playlist imports do. Spotify album tracks never carry one, so Spotify artist imports
  stored no tracks. The tracks also list their other credited artists after the imported artist.
- Importing a track, album or playlist no longer overwrites its credited artists: an artist
  already in the catalog keeps its per-provider image, url, popularity and genres and its sync
  fields. A credited artist is only created when missing, or given a provider entry it lacks.
- A refresh whose imports all fail no longer leaves the row `running`. Before, the recover cron put
  it back to `stale` first in line, and a few rows that always fail (for example artists deleted
  upstream) took every refresh sweep. Now the row records `lastSyncError: "refresh failed: <error>"`;
  if the provider no longer has it (404, 410, "not found") it is marked `syncStatus: "failed"`,
  otherwise (timeout, `5xx`, `429`, credentials) it goes back to `stale` with `nextSyncAt` pushed
  out by 1 h, 6 h, then 24 h (`syncRetryCount` counts the tries); the refresh only claims stale rows
  that are due, so it is not tried again before then. `markStale` with a future `now` makes the rows
  it marks due at once, so they are still refreshed by the next sweep. Upgrade note: rows that
  0.2.0's `markStale` already marked stale with a future `now` keep their `nextSyncAt`, so the
  refresh skips them until it passes (the end of their freshness window); calling `markStale` again
  does not change them, because it only marks `synced` rows. To refresh one sooner, re-import it
  with `importArtist` or `importTrack`.
- A refresh whose import completes but writes another row (for example Spotify answers
  `GET /tracks/{id}` with a relinked track that has a new id and a new ISRC, or an artist answer
  with a new id and name) no longer leaves the claimed row `running`. Before, the recover cron put
  it back to `stale` with its old `nextSyncAt`, so it was claimed first on every sweep and 10 such
  rows blocked every other stale row. Now the claimed row goes back to `synced` with its next
  refresh one freshness window away. A refresh that attaches to an import still in flight keeps
  its lease as before.
- The auto-import sweep no longer stops when 100 or more one-shot sources (no `cadenceMs`) have
  been imported. It read the first 100 enabled sources by `lastImportedAt`, and an imported
  one-shot source keeps its old time but is never due again, so 100 of them filled that window
  and no source with a `cadenceMs` was imported again. The sweep and its hourly cron check still
  read that window, so a run never finds fewer due sources than before, and also read sources
  with a `cadenceMs` through a new index that skips imported one-shot sources, so those no longer
  block the window. The order is unchanged (never imported first, then oldest `lastImportedAt`)
  and reads stay bounded at about 200 rows. With many different `cadenceMs` values, a due source
  past the second read's budget of about 100 rows is found only once it is among the first 100
  enabled sources, as before. No stored field, `enabled` value or return shape changes.
- Schema: a new `sources` index, `by_enabled_cadence` (`enabled`, `cadenceMs`,
  `lastImportedAt`), on existing fields. The next deploy builds it. The `sources` table is small,
  so no large-index prompt is expected; if `npx convex deploy` does ask (newer CLI versions ask
  before building an index on a large table), confirm it, or pass `--skip-large-indexes-check` in
  CI.
- `importArtist` with `tracks: "top"` or `"all"`: when the ISRC lookup for tracks that have none
  fails (for example a Spotify `5xx` after retries), the tracks that already have an ISRC are still
  stored, as in 0.2.0, and the lookup error is reported as `tracks partial: <error>` in the
  request's `resultSummary`. Before this fix the artist got 0 tracks. Album and playlist imports
  still fail as a whole on that error, as before.
- Deezer: an unknown or removed id (Deezer answers HTTP 200 with its `800` "no data" error, not
  a 404) now throws `deezer: <kind> "<id>" not found` from `getArtist`, `getTrack`, `getAlbum` and
  `getPlaylist`, so a refresh marks the row `failed` instead of retrying it every day. An artist's
  listed album that answers this way is skipped, as before, so `importArtist` with `tracks: "all"`
  still stores the other albums' tracks. Other Deezer error answers are handled as before.
- Spotify track lookups on a Development Mode app send one batch call (`GET /tracks?ids=`) per
  lookup instead of one per 50 tracks: after the first chunk answers 403, the other chunks are not
  sent and each track is looked up on its own.
- Docs: the `markStale` row in `docs/API.md` says that a future `now` sets the marked rows'
  `nextSyncAt` back to the current time.
- Docs: the README Quick start imports the artist with `tracks: "none"` (Spotify's top-tracks
  endpoint is gone for Development Mode apps), the README lists the Spotify Development Mode
  limits, and `ROADMAP.md` shows the repo public and stable releases on npm.

## [0.2.0] - 2026-11-28

### Added

- The npm package now ships `docs/API.md`, `CHANGELOG.md` and `llms.txt`, so the docs in
  `node_modules/@vllnt/convex-music/` match the installed version. `docs/API.md` has one heading
  per export and `Music` method, the public component functions that have no `Music` client
  method, the component crons and every error code; `llms.txt` links the bundled files with
  relative paths. Every export has a TSDoc summary.
- `Music.setRefreshEnabled(ctx, enabled)` (component `config.mutations.setRefreshEnabled`) turns the
  scheduled freshness refresh on or off. It is stored in a new one-row `settings` table.

### Changed

- **Breaking:** the scheduled freshness refresh is now opt-in, as documented. On a new or upgraded
  mount the `music:mark-stale-*` and `music:refresh-*` crons still run but do nothing:
  `sync.mutations.markStale` returns `0` and `sources.actions.runRefresh` returns
  `{ refreshed: 0 }`, so catalog rows (including rows the host wrote with `upsertArtist` /
  `upsertTrack`) are no longer re-imported from providers unless you ask for it. To keep the
  scheduled refresh, call `music.setRefreshEnabled(ctx, true)` once from a host mutation (see the
  README opt-in snippet). Registered sources are still imported by the hourly auto-import cron
  without it.
- **Breaking:** `sources.mutations.addSource` throws a `ConvexError` with code
  `UNSUPPORTED_SOURCE_TARGET` (and `kind` / `by` in `data`) for a `kind` / `by` pair the auto-import
  sweep cannot import. Supported: artist by `name` or `providerId`; track, playlist and album by
  `providerId`. Remove or re-add any source with another pair.
- **Breaking:** invalid input that 0.1.0 accepted now throws a typed `ConvexError` (codes in
  `docs/API.md`) instead of storing a bad row or silently returning nothing: `limit: 0`, a
  negative or a non-integer `limit` on `searchArtists`, `searchTracks`, `selectEligible`,
  `importPlaylist`, `importAlbum`, `runRefresh` and `runAutoImport`, or such a `scanLimit` on
  `selectEligible` (`INVALID_LIMIT`); a `count`
  that is not a positive integer on `consumeBudget` (`INVALID_COUNT`); a non-finite `ttlMs` on
  `put` (`INVALID_TTL`); a `cadenceMs` of 0 or less, or non-finite, on `addSource` (`INVALID_CADENCE`); and an empty
  `externalId` (`put`, `upsertArtist`, `upsertTrack`), empty `isrc`, empty or whitespace-only artist
  `name`, empty `providerId` (`upsertPlaylist`, `upsertAlbum`) or empty source `value`
  (`INVALID_ARGUMENT`). Pass positive integer limits (or omit them), finite TTLs and non-empty ids
  and names.
- **Breaking:** eight worker functions that only the component itself calls are now
  `internalQuery` / `internalMutation` / `internalAction`, so a host can no longer call them through
  `components.music`: `catalog.queries.getArtistByProvider`, `catalog.queries.getTrackByProvider`,
  `imports.actions.runArtistImport`, `imports.actions.runTrackImport`,
  `imports.actions.runPlaylistImport`, `imports.actions.runAlbumImport`,
  `sources.mutations.touchSource` and `sync.mutations.claimNextStale`. None is on the `Music` client or
  in `docs/API.md`; use `importArtist` / `importTrack` / `importPlaylist` / `importAlbum` and
  `fetchArtist` / `fetchTrack` instead. A breaking change in a `0.x` package ships as a minor, so this
  release is `0.2.0`.
- **Breaking:** `ImportPlaylistInput` and `ImportAlbumInput` no longer have a `withAlbum` field. A
  call that set it to `true` or `false` already failed at runtime with an extra-field error; a call
  that set it to `undefined` worked, because Convex drops `undefined` fields, and now fails to
  compile. Remove `withAlbum` from your `importPlaylist` / `importAlbum` calls. `withAlbum` stays on
  `ImportTrackInput`.
- `engines.node` is now `>=20` (was `>=18`): the lowest supported `convex`, 1.45.0, requires
  Node.js 20, so the package never ran on Node.js 18. The `convex` peer range is unchanged
  (`^1.45.0`).
- Runtime dependencies: `@convex-dev/rate-limiter` ^0.3.2 -> ^0.4.3 and `@convex-dev/action-cache`
  ^0.3.1 -> ^0.3.2. rate-limiter 0.4 adds a nested `batchWorker` child component and a
  `pendingUpdates` table; the next deploy creates them, and the host needs no migration.
  rate-limiter 0.4.3 also depends on `@convex-dev/batch-worker` and `convex-helpers` ^0.1.127
  (0.3.2 had no dependencies), and the newest `convex-helpers` declares `convex@^1.49.0`, so
  installing with `convex` 1.45 to 1.48 can print an unmet-peer warning.
- Import entry points run their traversal in the same action instead of a nested
  `ctx.runAction` (-1 action invocation per import, and per auto-import / refresh source), and
  name-targeted artist imports search through the adapter directly (-1 more action).
- Import requests move `queued -> claimed -> running` in one internal mutation (-1 mutation call
  per import).
- Imported tracks are upserted in batches of up to 50 per mutation instead of one mutation per
  track (an artist `tracks: "all"` import of 120 tracks: 3 mutation calls instead of 120). A
  failing track no longer blocks the rest of its batch; the import still reports the first error.
- The hourly auto-import cron runs a mutation that schedules the auto-import action only when an
  enabled source is due, so no auto-import action runs while no source is due. The two 6-hourly
  refresh actions (artists and tracks) still run.
- Unit-test files are no longer included in the published tarball. `package.json` `description`,
  `keywords` and `homepage` (now the package page) name the stack and the supported providers.
- The README documents the `/test` entry in a consuming app (needs `convex-test` and `vitest`), and
  that Deezer `importAlbum` and `importArtist` with `tracks: "top"` / `"all"` import no tracks,
  because Deezer's album and top-track lists carry no ISRC.
- Internal: dependency, CI, packaging-test and test-coverage updates.

### Fixed

- A refresh no longer retries forever when a row's provider is not configured. The refresh sweep
  now calls only the providers on a row that need no credentials or were set up with `configure`.
  A stale artist or track with none of them is marked `syncStatus: "failed"` with a
  `lastSyncError` naming its providers (or saying it has none), and the sweep stops picking it
  (before, it was claimed, failed, recovered to `stale` and claimed again every sweep, recording a
  failed import each time). One claim marks at most 25 such rows and the sweep then keeps going,
  so rows after them are still refreshed. Configure the provider and import the row again; a
  successful import or upsert sets it back to `synced` and clears `lastSyncError`.
- The auto-import sweep skips a source with an unsupported `kind` / `by` pair (stored before
  `addSource` checked it) and counts it in `skipped`, instead of throwing
  `unsupported source target` and stopping the whole sweep every hour.
- A negative, fractional or `NaN` `limit` on `sources.queries.listSources`,
  `imports.queries.listRequests`, `sync.queries.listStale` and `sync.mutations.recoverStuckSyncs`
  throws `INVALID_LIMIT` instead of an uncoded `TypeError` from the database; `limit: 0` still
  returns nothing.
- `sources.actions.consumeBudget` with a `count` above 60 (the budget's hourly capacity) throws
  `INVALID_COUNT` instead of a plain rate-limiter `Error`.

## [0.1.0] - 2026-09-01

### Added

- First release of `@vllnt/convex-music` — a provider-neutral, cached music catalog as a sandboxed
  Convex component.
- Durable catalog store: unified `artists` / `tracks` / `playlists` / `albums` tables with
  per-provider `providers[]` provenance, identity merge, the field-source projection policy, and a
  daily-rotation `selectEligible` primitive.
- Provider adapters behind one interface — Spotify, Apple Music (V8 Web-Crypto ES256 developer
  token), Deezer, MusicBrainz, Wikidata — plus a resilient `fetchJson` (429 + overload retry,
  `Retry-After`, capped backoff + jitter, per-request timeout) and bounded `mapWithConcurrency`.
- Read-through fetch (`fetch`, `search`, `resolveByIsrc`) and the import engine (`importArtist` /
  `importTrack` / `importPlaylist` / `importAlbum`) over a component-owned, guarded request
  control-plane with dedup.
- Sync lifecycle (freshness `mark-stale` → atomic `claimNextStale` refresh → stuck-sync recovery),
  opt-in auto-import with per-budget rate limiting, and a runtime `sources` registry.
- Credential seam (`configure`) storing provider secrets in a sandboxed `providerConfig` table,
  read only inside the component's token actions; optional tree-shakeable `./react` hooks.
- Cache core: a sandboxed `cacheEntries` table holding normalized track / artist / album facts,
  keyed by `(kind, provider, externalId)` with a `by_isrc` cross-reference and a `by_expiry` index.
- `Music` client class: `put`, `get`, `getByIsrc`, `invalidate`, `pruneExpired`, `stats`.
- Per-entry TTL (`ttlMs`) with a never-expires sentinel; expired entries read as cache misses and
  are reclaimed by the idempotent `pruneExpired` sweep.
- `example/convex/` host-app harness with 100% end-to-end coverage via `convex-test` (happy path
  plus expired-entry, unknown-key, and cross-provider ISRC paths).

### Changed

- Make freshness maintenance query indexed `nextSyncAt` due rows so fresh rows cannot starve stale
  detection, and make cache pruning/stats bounded via self-draining batches plus a maintained count.
- Track facts now carry `genres` (Apple) + `popularity` (Spotify), folded across providers; track
  `popularity` scales sync staleness.
- Treat Convex `_generated` output as CLI-owned, exclude it from formatting, and expose a
  dedicated codegen script.
- Refresh all direct dependencies to their latest compatible releases for canary validation.
- Require `convex@^1.45.0`, update `convex-test` to `^0.0.56`, and update
  `@convex-dev/action-cache` to `^0.3.1`.

### Fixed

- Dispatch registered sources only to compatible import APIs, including albums, and leave failed
  imports due for retry instead of marking them imported.
- Recover abandoned import requests so dead deduplication rows cannot block future work, prune
  terminal request history after 30 days, and rotate provider token-cache keys with credentials.
- Detect truncated provider album/playlist membership and merge newly observed tracks into existing
  membership instead of destructively replacing it with a partial page or caller-limited import.
- Reconcile the maintained cache counter for pre-upgrade rows in bounded batches, and heartbeat
  running imports so abandoned-request recovery does not invalidate healthy traversals.
