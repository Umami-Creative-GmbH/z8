# Next 16.4.6 harness requalification (#2340)

The performance harness was qualified for Next 16.4.3 while the repository
installed 16.4.6. The observer therefore reported unknown cache coverage, and
the producer-chain and multi-instance admissions refused the installed version.
This record gives the reason for each pin. It is not a timing baseline
or release acceptance.

Both published npm packages were compared file by file. "Identical" means equal
SHA-256 in 16.4.3, 16.4.6 and the installed, patched package.

## Pins

| Pin | Why it holds on 16.4.6 |
| --- | --- |
| Observer gate, `apps/webapp/src/lib/performance-fixture-observer.ts` | `server/use-cache/handlers.js`, `server/lib/cache-handlers/default.js`, `default.external.js` and `server/lib/lru-cache.js` are identical, so the wrapped object and its `get` contract are unchanged. `use-cache-wrapper.js` changed, but both of its reads are still `cacheHandler.get(key, implicitTags)`. |
| `cacheDefinition` in `collector.mjs`; `observer.cacheHandler` in `fixture.mjs` and `team-directory-fixture.mjs` | Labels for the counts from that gate, so they use the harness's `qualifiedNextVersion`. |
| Artifact admission in `multi-instance-fixture.mjs` | Its preload wraps the same identical handler. `server/config-shared.js`, which holds the config defaults, is identical, so the 50 MiB native-memory condition is unchanged. |
| `targetedPrefetchProducerChain` in `fixture-browser.mjs` | All five size/SHA-256 pairs are identical, and no file in `client/components/segment-cache` or `client/components/router-reducer` changed. |
| `nextStreamCompletionPatch` | Its `nextVersion` and `patchSha256` are corrected separately in #2336, not by this change. The installed CJS/ESM hashes already matched. `lockSha256` is removed: every dependency change made it stale and nothing compared it with `bun.lock`. The patch and module hashes identify the patched runtime. |

The version stays a reviewed constant and is not read from the installed package.
Deriving it would admit every future Next version without a check.

`originalTeamTemporaryProfiles` in `team-temporary-value-authority.mjs` also hashes
Next files. Those profiles identify four specific older builds, match neither
version's `package.json`, and stay unchanged.

## Comparing with older evidence

- The `cacheHandler` label and the producer-chain digest (part of the targeted
  prefetch source epoch) changed. Evidence captured on 16.4.3 cannot be combined
  with evidence captured on 16.4.6.
- Plans and artifacts that still carry `nextStreamCompletionPatch.lockSha256` are refused.
  Generate a new plan.
- `use-cache-wrapper.js` now waits for nested cache metadata before it completes an
  entry, and encodes binary form fields differently in cache keys. It also throws when a
  joiner nested in `unstable_cache` lacks root params that the fill read. Outcomes,
  cache counts or timings can differ between the versions without an application change.
- 16.4.6 emits the Turbopack bootstrap of static shells as a separate inline script. It has no `__next_f` marker, so it is outside
  `inlineRscDecodedBytes`.

## Verification

`check-observer` ran on 21 December 2026 with Bun 1.5.0 against disposable local
PostgreSQL, Valkey and RustFS containers and a v2 collector. It passed in full:

```json
{"driverQueries":5,"returnedRows":6,"poolAcquisitions":3,"eventLoopProbes":6,"eventLoopDelayMs":35.08789999999999,"cacheHits":2,"cacheMisses":2,"firstWindowCacheKnown":false,"laterWindowCacheKnown":true}
```

Browser captures and the live two-replica fixture were not rerun. Their pins rest
on the file comparison and the harness test suites.

## Requalifying for the next upgrade

`scripts/performance/qualified-next-version.test.mjs` and
`performance-fixture-observer.test.ts` fail when the installed version changes.

1. Compare the files named above between the old and new npm packages, including
   the callers of `cacheHandler.get`.
2. If a producer file changed, review it before recording its new size and hash.
3. Update `qualified-next-version.mjs`, the observer constant and the producer-chain
   version, and record the reasons here or in a successor document.
4. Run `check-observer` with a collector against a disposable fixture.
