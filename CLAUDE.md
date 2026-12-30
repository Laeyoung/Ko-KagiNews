# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Kagi News (kite.kagi.com) front-end — a client-rendered SvelteKit app that presents a once-daily, curated news digest. This fork (`Laeyoung/Ko-KagiNews`) adds Korean translation support; see `docs/korean-translation-spec.md` for that ongoing work.

**The front-end holds no news data of its own.** Every `src/routes/api/**/+server.ts` route is a thin proxy to `https://kite.kagi.com/api` via `createProxy()` in `src/lib/server/proxy.ts`. There is no database of stories and no generation/translation pipeline in this repo — the upstream Kagi backend produces the content. (Drizzle/postgres deps exist but are not the story source.)

## Commands

Tooling is split: **npm** for app scripts, **bun** for the standalone `scripts/*.ts` utilities (matches CI, which uses `oven-sh/setup-bun`).

```bash
npm run dev              # Vite dev server
npm run build            # Production build (@sveltejs/adapter-node → ./build)
npm start                # node build  (run the built server)

npm run build:cloudflare   # Build the Cloudflare Worker (→ .svelte-kit/cloudflare)
npm run preview:cloudflare # wrangler dev on that build
npm run smoke:cloudflare -- http://127.0.0.1:8787 --local  # Check a running Worker

npm run check            # svelte-kit sync + svelte-check (types)
npm run lint             # Biome lint          / lint:fix to autofix
npm run format           # Biome format --write / format:check to verify
npm run biome:check      # Biome lint+format together / biome:fix to apply

npm test                 # Vitest watch
npm run test:unit        # Unit tests only  (vitest.config.unit.ts, jsdom)
npm run test:integration # Integration tests (vitest.config.integration.ts, node, hits live API)
npm run test:all         # Everything
```

Run a single test file / test:
```bash
npx vitest run --config vitest.config.unit.ts src/lib/utils/urlEncoder.test.ts
npx vitest run --config vitest.config.unit.ts -t "name of the test"
```

- **Unit tests** (`*.test.ts`) run in jsdom; `$app/environment` is aliased to `src/app.ts` and `$lib` to `src/lib`. `*.integration.test.ts` are excluded here.
- **Integration tests** (`*.integration.test.ts`) run in node with `pool: 'forks'` and a 10s timeout — they make real network calls to the API, so expect flakiness offline.
- Formatting is **Biome**, but the CI quality workflow also runs **Prettier** (with import + tailwind sorting plugins) on changed files. Biome config: tabs, width 100, `useTemplate` enforced, `noNonNullAssertion` off.

## Data flow (read this before touching data loading)

The content model is one immutable "batch" per day (published 12:00 UTC). Three-step load, all going through the local proxy to the Kagi backend:

1. `GET /api/batches/latest?lang=` → resolves the latest batch id (`batchService.loadInitialData`)
2. `GET /api/batches/{batchId}/categories` → category list (maps slug ↔ UUID)
3. `GET /api/batches/{batchId}/categories/{categoryUuid}/stories?lang=` → stories (`storiesService.loadStories`)

The front-end resolves "latest" once, then always navigates via the `[batchId]` route; the `latest/...` story routes are for external consumers. `chaos` data is fetched two ways — `batchService` uses `/batches/{batchId}/chaos`, while `chaosIndexService` falls back to `/batches/latest/chaos` when no current batch is set.

Route params are validated by matchers in `src/params/` (`batchId` accepts UUID, `YYYY-MM-DD.N` slug, or legacy `YYYY-MM-DD`). `getApiBaseUrl()` in `src/lib/utils/apiUrl.ts` returns relative `/api` in the browser and an absolute URL server/test-side.

## Architecture layers

- **Pages are not rendered on the server**: `src/routes/+layout.ts` sets `ssr = false`, so every page is the same small HTML shell and Cloudflare's 10 ms CPU limit holds. Don't add `+page.server.ts` or `+layout.server.ts` loads (each costs an extra `__data.json` request); `s/[code]` is the exception, because it answers with a redirect. The smoke test fails if rendering comes back.
- **Loading screen**: `#boot-splash` in `src/app.html` is a static copy of `SplashScreen.svelte` and shows until the app mounts. Change both together; `src/lib/client/bootSplash.test.ts` compares the copy and the animations, not the colours or sizes.
- `src/routes/api/**/+server.ts` — proxy endpoints (see above). Widgets (`/api/widgets/{crypto,f1,nfl,nhl,weather}`) and helpers like `image-proxy`, `favicon-proxy`, `geocode`, `shorten` are the non-trivial ones.
- `src/lib/services/` — data-fetching + domain logic (`batchService`, `storiesService`, `mediaService`, `chaosIndexService`, `onThisDayService`, search under `services/search/`). `dataService.ts` is a facade + a reload pub/sub (`onReload`/`beforeReload`).
- `src/lib/stores/*.svelte.ts` — Svelte 5 runes-based state (theme, language, settings, timeTravel, etc.).
- `src/lib/data/settings.svelte.ts` — the **authoritative** settings source (localStorage-backed). `settings.language` (UI) and `settings.dataLanguage` (content `lang` param via `getLanguageForAPI()`) live here. The parallel `stores/language.svelte.ts` / `dataLanguage.svelte.ts` are secondary and sync asymmetrically — changing a language default requires editing both places (see spec §2.2).
- `src/lib/components/` — Svelte 5 components (feature-grouped: `contribute/`, `crypto/`, `f1/`, `nfl/`, `nhl/`, `common/`).
- `src/lib/data/migrations/` — versioned localStorage/settings migrations.
- `src/lib/locales/*.json` — UI i18n (16 languages; no `ko.json` yet). `src/lib/constants/languages.ts` lists `SUPPORTED_LANGUAGES` (`ko` already declared).
- `src/lib/client/clarity.ts` — third-party analytics loader; see [Analytics](#analytics-microsoft-clarity) below.

## Analytics (Microsoft Clarity)

`src/lib/client/clarity.ts` is the **only** third-party analytics in the app (heatmaps + **session recordings**). It is scheduled from the root layout's `onMount` and runs on idle. The default project id in `clarity.ts` is this fork's Clarity project; forks must override it via `VITE_CLARITY_PROJECT_ID`.

- **Gate**: loads only when `VITE_CLARITY_ENABLED=true` at build time — set it on the production environment only (Vercel: the Production environment; Cloudflare: a repository variable read by `deploy-cloudflare.yml`), since preview/CI builds are also `dev === false`. Not a runtime kill-switch: removing the var needs a redeploy.
- **No cookie-consent gate exists yet.** Do not enable the flag before a consent gate and a privacy notice ship (GDPR Art.6/ePrivacy 5(3), PIPA Art.15/22, 28-8, 30).
- **Masking**: the `data-clarity-mask="true"` attribute (masks a node and its descendants) is applied to the surfaces enumerated in the `clarity.ts` docstring — that docstring is the canonical list. Add the attribute when introducing UI that renders user input outside a real form field; dashboard masking mode is assumed to be **Strict** and only covers form fields on Balanced.
- **CSP**: `kit.csp` (hash mode) is built by `src/lib/server/csp.js`. `script-src` allows only same-origin, hashed inline scripts (the `app.html` theme script is hashed automatically at build time) and `*.clarity.ms`. Adding a new third-party script or iframe host means adding it there, or the browser blocks it. Don't switch to nonce mode: pages are CDN-cached (`hooks.server.ts`), so the nonce would be shared across visitors.
- **Verifying it is live**: load production and confirm a `clarity.ms/tag/` request in the network panel, then check the Clarity dashboard's live sessions.

## Deployment

`svelte.config.js` picks the adapter at build time: `DEPLOY_TARGET=cloudflare` (set by `build:cloudflare`) → Cloudflare Workers, else `VERCEL` → Vercel, else node. Cloudflare is production: `main` is deployed there while the repository variable `CLOUDFLARE_DEPLOY_ENABLED` is `true`. Vercel still builds the app as a fallback, but `vercel.json` redirects `ko-kaginews.vercel.app` to Cloudflare. Runbook: `docs/cloudflare-deployment.md`.

- **Cache headers**: lifetimes per path live once in `src/lib/server/cachePolicy.ts`. `hooks.server.ts` turns them into Vercel/node headers, or into Cloudflare ones via `cloudflareCache.ts`. Read the comment there before changing either: on Cloudflare a response without an explicit `no-store` gets cached and shared.
- **Static file headers** exist twice: `vercel.json` and `_headers`. Keep them in step.
- **Patched adapter**: `scripts/uncached-missing-assets.mjs` edits the generated Worker so that 404s under `/_app/immutable/` are not cached. The build stops if an adapter update changes that code.
- **No filesystem at runtime** on Vercel or Cloudflare: sidecars are bundled through `src/lib/server/bundledSidecars.ts`.

## Community data files (edited via PR, validated in CI)

- `kite_feeds.json` — community RSS feeds by category. Feeds may be any language (backend auto-translates); keep one category per topic regardless of feed language. Validated/sorted by `scripts/{validate,sort}-feeds.ts`.
- `core_feeds.py` — Kagi's official core feeds (Python). Sorted by `scripts/sort-core-feeds.py`.
- `media_data.json` — source/publisher metadata. Validated by `scripts/validate-media.ts`.
- `src/lib/data/contentFilters.json` — user-facing keyword blur/hide filters (multi-language keywords, lowercase).

The `quality.yml` CI workflow runs the matching validator only when the corresponding file changes, and posts suggestions via reviewdog.

## CI

- `ci.yml` — svelte-kit sync + `svelte-check` (uses `tsconfig.svelte-check.json`).
- `build-test.yml` — build, unit tests w/ coverage, then boots the preview server, smoke-tests `/` and `/latest`, runs Lighthouse, then `test:all`.
- `build-test.yml` also has a `cloudflare` job: builds the Worker, `wrangler deploy --dry-run`, then smoke-tests it under `wrangler dev`. Needs no credentials.
- `deploy-cloudflare.yml` — builds and deploys `main` to Cloudflare. Runs on push and is called by `translate.yml` after it pushes sidecars (a `GITHUB_TOKEN` push triggers no workflows). No-op unless `CLOUDFLARE_DEPLOY_ENABLED` is `true`.
- `quality.yml` — Prettier + Biome + JSON/data-file validation on changed files (advisory, reviewdog).
- `sort-feeds.yml` — feed sorting automation.
