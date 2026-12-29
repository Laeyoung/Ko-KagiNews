# Vercel → Cloudflare Workers 이관 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 같은 코드베이스를 Cloudflare Workers에 배포할 수 있게 하고, 번역 크론이 만든 커밋까지 자동으로 배포되게 한다. Vercel 배포의 동작은 바꾸지 않는다.

**Architecture:** 빌드 때 `DEPLOY_TARGET`으로 어댑터를 고른다. 경로별 캐시 정책은 하나로 두고, `hooks.server.ts`가 런타임에 플랫폼을 판별해 Vercel용 또는 Cloudflare용 헤더로 바꾼다. 배포는 저장소 변수로 켜는 GitHub Actions 워크플로가 맡고, 번역 워크플로가 이를 직접 호출한다.

**Tech Stack:** SvelteKit 2, `@sveltejs/adapter-cloudflare` 7, wrangler 4, Workers Static Assets, Workers Cache, GitHub Actions, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-29-cloudflare-migration-design.md`

## Global Constraints

- Vercel과 node의 `Cache-Control` 출력은 지금과 한 글자도 달라지지 않는다. 기존 `cachePolicy.test.ts`, `hooks.server.test.ts`, `publicRequestHeaders.test.ts`는 수정하지 않는다.
- 기본 어댑터는 node다. `wrangler`는 `DEPLOY_TARGET=cloudflare`일 때만 불러온다.
- 의존성은 `@sveltejs/adapter-cloudflare@^7.2.10`, `wrangler@^4.177.0` 두 개만 추가한다. 기존 패키지의 버전 변경은 `package-lock.json`의 `ws` 8.21.0 → 8.23.1만 허용한다.
- 계정 ID, 토큰, 도메인을 저장소에 넣지 않는다. 실제 배포, 로그인, GitHub 설정 변경은 하지 않는다.
- 업스트림(`kite.kagi.com`)은 요청을 몰아 보내면 429를 반환한다. 반복 측정은 로컬 스텁으로 한다.
- 변경한 파일은 `npx biome check <파일>`을 통과한다. 기존 위반은 고치지 않는다.
- 단위 테스트는 기본 jsdom 환경에서 작성한다. `src/tests/setup.ts`가 `window`를 요구하므로 `@vitest-environment node`는 로드에 실패하고, 같은 파일이 `global.fetch`를 빈 mock으로 바꾸므로 실제 `fetch`는 쓸 수 없다. 이 파일은 수정하지 않는다.
- 이관 전 기준: 단위 테스트 366개 통과·1개 건너뜀, 타입 오류 0개.
- 각 Task 끝에서 로컬 커밋한다. 푸시하지 않는다. `docs/reviews/`의 파일은 커밋하지 않는다.
- 커밋 메시지는 `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`로 끝낸다.

## Review Focus

1. 업스트림이 `Public, Max-Age=300`처럼 대소문자를 섞거나 지시자를 중복해 보내도 정책 없는 응답은 `private`이 된다. (Task 2)
2. 헤더를 바꿀 수 없는 응답(`Response.redirect()`나 `fetch` 결과를 그대로 반환)이 와도 예외 없이 처리하고 본문과 상태를 보존한다. (Task 2)
3. ETag가 없거나 이미 약한 ETag면 그대로 둔다. `W/W/"…"`가 되면 안 된다. (Task 2)
4. `CLOUDFLARE_SITE_URL`이 `/`로 끝나도 스모크 테스트가 `//api/…`를 요청하지 않는다. (Task 5)
5. 배포 직후 사이트가 응답하지 않거나 JSON 대신 HTML 오류 페이지를 주면, 스모크 테스트는 예외로 죽지 않고 어떤 검사가 실패했는지 출력한 뒤 종료 코드 1로 끝난다. (Task 5)

---

## File Structure

| 파일 | 책임 |
|---|---|
| `src/lib/server/proxy.ts` (수정) | 조건부 헤더를 업스트림에 보내지 않는다 |
| `src/lib/server/cachePolicy.ts` (수정) | 경로별 정책 값과 Vercel용 문자열 |
| `src/lib/server/cloudflareCache.ts` (신규) | 플랫폼 판별, Cloudflare용 헤더 적용 |
| `src/hooks.server.ts` (수정) | 저장 조건 판단 후 플랫폼별 헤더 선택 |
| `src/lib/server/translations.ts` (수정) | 번들 sidecar를 쓸 때의 로그 |
| `svelte.config.js`, `wrangler.jsonc`, `_headers` | 빌드 타깃과 Worker 설정 |
| `scripts/smoke-cloudflare.mjs` (신규) | 로컬·원격 공용 스모크 테스트 |
| `.github/workflows/deploy-cloudflare.yml` (신규) | 배포 |
| `.github/workflows/{translate,build-test,ci}.yml` (수정) | 배포 호출, CI 검증 |
| `docs/cloudflare-deployment.md` (신규) | 운영 문서 |

---

### Task 1: 프록시가 조건부 헤더를 업스트림에 보내지 않는다

**Files:**
- Modify: `src/lib/server/proxy.ts` (`createProxy`)
- Test: `src/lib/server/proxy.test.ts` (신규)

**Interfaces:**
- Produces: `createProxy(endpoint: string): RequestHandler` (시그니처 불변)

- [ ] **Step 1: 실패하는 테스트 작성** — `vi.stubGlobal('fetch', …)`로 업스트림 `Request`를 잡아 확인한다.

```ts
it.each(['GET', 'HEAD'])('drops conditional headers on %s', async (method) => {
	const sent = await capture(method, {
		'if-none-match': 'W/"abc"',
		'if-modified-since': 'Tue, 29 Dec 2026 00:00:00 GMT',
		'accept-language': 'ko',
	});
	expect(sent.headers.has('if-none-match')).toBe(false);
	expect(sent.headers.has('if-modified-since')).toBe(false);
	expect(sent.headers.get('accept-language')).toBe('ko');
});

it('keeps conditional headers on writes', async () => {
	const sent = await capture('POST', { 'if-none-match': '*' });
	expect(sent.headers.get('if-none-match')).toBe('*');
});
```

- [ ] **Step 2: 실패 확인** — `npx vitest run --config vitest.config.unit.ts src/lib/server/proxy.test.ts` → 첫 테스트가 FAIL
- [ ] **Step 3: 구현** — `proxyRequest.headers.delete('host')` 옆에서 GET·HEAD일 때 두 헤더를 지운다. 이유를 주석으로 남긴다: 이 프록시는 304를 전달할 수 없다(Node는 예외, workerd는 캐시 정책 훼손).
- [ ] **Step 4: 통과 확인** — 같은 명령이 PASS
- [ ] **Step 5: 커밋** — `fix(proxy): stop forwarding conditional headers upstream`

### Task 2: Cloudflare용 캐시 헤더

**Files:**
- Modify: `src/lib/server/cachePolicy.ts`, `src/hooks.server.ts`
- Create: `src/lib/server/cloudflareCache.ts`
- Test: `src/lib/server/cloudflareCache.test.ts`, `src/hooks.server.cloudflare.test.ts` (신규)

**Interfaces:**
- Produces (`cachePolicy.ts`):
  - `type CachePolicy = { browserMaxAge: number; edgeTtl: number; swr: number }`
  - `cachePolicyFor(method: string, pathname: string): CachePolicy | null`
  - `cacheControlFor(method: string, pathname: string): string | null` (출력 불변)
- Produces (`cloudflareCache.ts`):
  - `isCloudflare(platform: Readonly<App.Platform> | undefined): boolean` — `platform !== undefined && 'caches' in platform`. 어댑터가 `App.Platform.caches`를 선언하므로 `globals.d.ts`는 바꾸지 않는다.
  - `toPrivateCacheControl(value: string | null): string`
  - `applyCloudflareCacheHeaders(response: Response, policy: CachePolicy | null): Response`

정책 값: 이미지·파비콘 `{ 86400, 604800, 604800 }`, 5분 `{ 0, 300, 3600 }`, 1시간 `{ 0, 3600, 86400 }`.

- [ ] **Step 1: 헤더 변환 테스트 작성**

```ts
it.each([
	[null, 'private, no-cache'],
	['', 'private, no-cache'],
	['public, max-age=300', 'private, max-age=300'],
	['Public, Max-Age=300, public, s-maxage=600', 'private, Max-Age=300'],
	['max-age=60', 'private, max-age=60'],
	['no-store', 'no-store'],
	['private, max-age=60', 'private, max-age=60'],
	['no-cache, no-store', 'no-cache, no-store'],
])('toPrivateCacheControl(%j) → %j', (input, expected) => {
	expect(toPrivateCacheControl(input)).toBe(expected);
});
```

- [ ] **Step 2: 헤더 적용 테스트 작성** — `cdn`은 `cloudflare-cdn-cache-control` 헤더다.

| 입력 | 기대 |
|---|---|
| 5분 정책, ETag `"abc"` | `cdn` = `public, max-age=300, stale-while-revalidate=3600, stale-if-error=3600`, `cache-control` = `public, no-cache`, ETag = `W/"abc"` |
| 이미지 정책 | `cdn` = `public, max-age=604800, stale-while-revalidate=604800, stale-if-error=604800`, `cache-control` = `public, max-age=86400` |
| 정책 `null`, `public, max-age=300`, ETag `"abc"` | `cdn` = `no-store`, `cache-control` = `private, max-age=300`, ETag = `"abc"` |
| 5분 정책, ETag `W/"abc"` / 없음 | `W/"abc"` 그대로 / 헤더 없음 |
| `Response.redirect('https://x.test/next', 302)`(헤더가 불변), 정책 `null` | 예외 없음, 상태 302, `location` 유지, `cdn` = `no-store` |
| `new Response('hello', { status: 404 })`, 정책 `null` | 상태 404, 본문 `hello` |

- [ ] **Step 3: 훅 테스트 작성** — 기존 `run` 헬퍼에 `platform: { caches: {} }`를 더한 헬퍼를 쓴다.

| 요청 / 응답 | 기대 |
|---|---|
| `GET /` / 200 | `cdn`이 5분 정책 |
| `GET /api/batches/latest`, 쿠키 `_clck=a` / 200 | `cdn`이 5분 정책 |
| `GET /api/batches/latest`, 쿠키 `session=x` / 200 | `cdn` = `no-store`, `cache-control`에 `private` |
| `GET /api/batches/latest`, `Authorization` / 200 | `cdn` = `no-store` |
| `GET /api/batches/latest` / 200 + `Set-Cookie` | `cdn` = `no-store`, `set-cookie` 유지 |
| `GET /api/batches/latest` / 429, `public, max-age=300` | `cdn` = `no-store`, `private, max-age=300` |
| `HEAD /` / 200 | `cdn` = `no-store` |
| `GET /api/search` / 200, `public, max-age=300` | `cdn` = `no-store`, `private, max-age=300` |
| `GET /api/sync` / 200, 헤더 없음 | `cdn` = `no-store`, `private, no-cache` |
| `platform`이 `undefined` 또는 `{ req: {} }`, `GET /` | `cdn` 없음, `cache-control`에 `s-maxage=300` |

- [ ] **Step 4: 실패 확인** — `cloudflareCache.test.ts`는 모듈이 없어 FAIL. 훅 테스트는 Cloudflare 경로의 단언에서 FAIL하고 `platform`이 없는 경우는 PASS
- [ ] **Step 5: 구현** — `cacheControlFor`는 `cachePolicyFor`의 결과를 문자열로 바꾼다. `browserMaxAge`가 0일 때만 `must-revalidate`를 넣는다. 훅은 "저장 조건을 만족하면 정책, 아니면 `null`"을 한 번 계산하고, Cloudflare면 `applyCloudflareCacheHeaders`의 결과를 반환하며 아니면 지금처럼 `cache-control`만 바꾼다. 응답은 `new Response(response.body, response)`로 복사한다. D1~D4를 막는 이유를 `cloudflareCache.ts` 상단 주석에 적는다.
- [ ] **Step 6: 통과 확인** — `npx vitest run --config vitest.config.unit.ts src/lib/server src/hooks.server.test.ts src/hooks.server.cloudflare.test.ts`가 PASS. `git diff --stat`에 기존 테스트 파일이 없어야 한다.
- [ ] **Step 7: 커밋** — `feat(cache): emit Cloudflare-specific cache headers`

### Task 3: 번들 sidecar 로그

**Files:**
- Modify: `src/lib/server/translations.ts` (`logTranslationsDirOnce`)
- Test: `src/lib/server/__tests__/translations.test.ts` (테스트 추가, 기존 테스트는 유지)

- [ ] **Step 1: 실패하는 테스트 작성** — `dirLogged`가 모듈 상태이므로 `vi.resetModules()` 뒤 동적 `import()`로 불러오고, `TRANSLATIONS_DIR`은 없는 경로로 둔다.
  - 번들 2개(기존 mock): `console.log`가 `sidecars bundled at build time`과 `2`를 포함해 한 번 호출되고 `console.warn`은 호출되지 않는다.
  - 번들 0개(`vi.doMock('../bundledSidecars', () => ({ bundledSidecars: {} }))`): `console.warn`이 `Korean will fall back to English`를 포함해 호출된다.
- [ ] **Step 2: 실패 확인** — 첫 테스트가 FAIL
- [ ] **Step 3: 구현** — 디렉터리가 없을 때 `Object.keys(bundledSidecars).length`가 0보다 크면 `` `[translations] ${abs} is not on disk — using ${n} sidecars bundled at build time` ``를 `console.log`로 남긴다. 0이면 기존 경고를 유지한다.
- [ ] **Step 4: 통과 확인 후 커밋** — `fix(translations): report bundled sidecars instead of a false warning`

### Task 4: Cloudflare 빌드 타깃

**Files:**
- Modify: `svelte.config.js`, `package.json`, `bun.lock`, `package-lock.json`, `.gitignore`
- Create: `wrangler.jsonc`, `_headers`
- Test: `scripts/deploy-target.test.ts` (신규)

**Interfaces:**
- Produces: npm 스크립트 `build:cloudflare`, `preview:cloudflare`, `deploy:cloudflare`; Worker 이름 `ko-kaginews`; 출력 `.svelte-kit/cloudflare`

- [ ] **Step 1: 실패하는 테스트 작성** — 자식 프로세스(`execFileSync(process.execPath, ['--input-type=module', '-e', …])`)에서 `svelte.config.js`를 불러 `kit.adapter.name`을 출력한다. Vitest가 wrangler를 변환하지 않게 하기 위해서다. 부모의 `VERCEL`, `DEPLOY_TARGET`은 지우고 시작한다.

| 환경 | 기대 |
|---|---|
| 없음 | `@sveltejs/adapter-node` |
| `VERCEL=1` | `@sveltejs/adapter-vercel` |
| `DEPLOY_TARGET=cloudflare` | `@sveltejs/adapter-cloudflare` |
| `DEPLOY_TARGET=cloudflare`, `VERCEL=1` | `@sveltejs/adapter-cloudflare` |

같은 파일에서 `_headers`를 읽어 `/news/*`와 `/news/manifest.json` 규칙이 Spec §6.4와 같은지, `static/_headers`가 없는지 확인한다.

- [ ] **Step 2: 의존성 추가** — `package.json`을 한 번만 바꾸고 두 잠금 파일을 맞춘다.

```bash
bun add -d '@sveltejs/adapter-cloudflare@^7.2.10' 'wrangler@^4.177.0'
npm install --package-lock-only --ignore-scripts
```

확인: 두 잠금 파일을 `origin/main`과 비교해 기존 패키지의 버전 변경이 `ws`(npm)뿐이고, `bun.lock`의 `cheerio`가 여전히 `undici@7.18.2`를 쓴다. `bun install --frozen-lockfile`이 성공한다.

- [ ] **Step 3: 설정 작성** — `svelte.config.js`는 Cloudflare일 때만 `(await import('@sveltejs/adapter-cloudflare')).default()`를 호출한다. `_headers`는 Spec §6.4 그대로 쓴다. `.gitignore`에 `.wrangler/`, `.dev.vars*`를 추가한다. `wrangler.jsonc`:

```jsonc
{
	"$schema": "node_modules/wrangler/config-schema.json",
	"name": "ko-kaginews",
	"main": ".svelte-kit/cloudflare/_worker.js",
	"compatibility_date": "2026-12-15",
	"workers_dev": true,
	"assets": { "binding": "ASSETS", "directory": ".svelte-kit/cloudflare" },
	"cache": { "enabled": true },
	"observability": { "enabled": true }
}
```

스크립트:

```json
"build:cloudflare": "node scripts/prepare-static-news.mjs && DEPLOY_TARGET=cloudflare vite build",
"preview:cloudflare": "wrangler dev",
"deploy:cloudflare": "wrangler deploy"
```

- [ ] **Step 4: 검증**
  - `npx vitest run --config vitest.config.unit.ts scripts/deploy-target.test.ts` → PASS
  - `npm run build` → `build/index.js` 생성
  - `VERCEL=1 npm run build` → `.vercel/output` 생성
  - `npm run build:cloudflare && npx wrangler deploy --dry-run` → 성공, 업로드 크기 출력
  - `.svelte-kit/cloudflare/_headers`에 `/news/*` 규칙과 `/_app/immutable/*` 규칙이 모두 있다
- [ ] **Step 5: 커밋** — `feat(deploy): add Cloudflare Workers build target`

### Task 5: 스모크 테스트 스크립트

**Files:**
- Create: `scripts/smoke-cloudflare.mjs`
- Modify: `package.json` (`"smoke:cloudflare": "node scripts/smoke-cloudflare.mjs"`)
- Test: `scripts/smoke-cloudflare.test.ts` (`runSmoke`는 가짜 `fetch`를 주입하고, CLI는 `node:http` 스텁 서버와 자식 프로세스로 확인)

**Interfaces:**
- Produces: `runSmoke(options: { baseUrl: string; local?: boolean; translationsEnabled?: boolean; fetch?: typeof globalThis.fetch; sleep?: (ms: number) => Promise<void> }): Promise<{ failures: string[]; warnings: string[] }>`
- CLI: `node scripts/smoke-cloudflare.mjs <baseUrl> [--local]`. `TRANSLATIONS_ENABLED !== 'false'`를 `translationsEnabled`로 넘긴다. 실패는 `FAIL <검사 이름>: <원인>`, 경고는 `WARN …`으로 출력한다. 실패가 있으면 종료 코드 1, URL이 없으면 사용법을 출력하고 종료 코드 1.

검사 순서(순차 실행):

| # | 요청 | 통과 조건 |
|---|---|---|
| 1 | `GET /` | 200, `text/html`, `content-security-policy` 있음, ETag가 `W/`로 시작. 로컬은 `cloudflare-cdn-cache-control`이 5분 정책과 일치 |
| 2 | 로컬: 추가 헤더 없이 `GET /`를 한 번 더 | `cf-cache-status`가 `HIT`가 아님(어댑터의 Cache API에 저장되지 않음) |
| 2 | 로컬: `GET /` + `If-None-Match: <1의 ETag>` | 200 |
| 2 | 원격: `GET /` 최대 6회, 5초 간격 | `cf-cache-status`가 `HIT` 또는 `UPDATING` |
| 3 | `GET /api/batches/latest?lang=ko` | 200, JSON의 `id`가 비어 있지 않은 문자열 |
| 4 | `GET /news/manifest.json` | 200, JSON 객체. 비어 있으면 5를 건너뛰고, `translationsEnabled`일 때만 경고 |
| 5 | 첫 항목의 정적 JSON, 같은 배치·카테고리의 `/api/batches/…/stories?lang=ko` | 정적 JSON은 200이고 `immutable`, API 응답은 200이고 `/[가-힣]/`과 일치 |
| 6 | `GET /api/health` | `cache-control`에 `public` 없음. 로컬은 `cloudflare-cdn-cache-control`이 `no-store` |

- 로컬의 두 검사는 나눠서 보낸다. Node의 `fetch`는 조건부 요청에 `cache-control: no-cache`를 자동으로 붙이고, 그러면 어댑터가 캐시 조회를 건너뛰어 `HIT`가 절대 나오지 않는다.
- 429 응답은 5초, 15초 뒤 두 번까지 다시 시도하고, 그래도 429면 실패로 기록한다.
- 요청 하나의 제한 시간은 30초다. 네트워크 오류, JSON 파싱 오류도 `failures`에 `검사 이름: 원인` 형식으로 기록하고 다음 검사로 넘어간다.
- `baseUrl` 끝의 `/`는 제거한다.

- [ ] **Step 1: 실패하는 테스트 작성** — 정상 스텁(로컬)은 `failures`와 `warnings`가 빈 배열이다. 여기서 한 가지씩 바꾼다.
  - ETag가 강한 값 → 실패
  - 로컬에서 두 번째 `/`가 `HIT` → 실패
  - 원격에서 `cf-cache-status`가 `MISS`, `BYPASS`, `HIT` 순서 → 통과. 계속 `MISS` → 실패
  - manifest가 `{}` → 번역 켜짐은 경고 1개·실패 0개, 꺼짐은 경고 0개
  - `/api/health`가 `public, max-age=300` → 실패
  - `/api/batches/latest`가 HTML 502 → 예외 없이 실패 1개, 뒤 검사도 실행됨
  - `/api/batches/latest`가 상태 200의 `text/html` → JSON 파싱 오류가 예외 없이 실패로 기록됨
  - 429 한 번 뒤 200 → 통과
  - `baseUrl`이 `/`로 끝남 → 가짜 `fetch`가 받은 URL의 경로에 `//`가 없음
  - 가짜 `fetch`가 `TypeError('fetch failed')`를 던짐 → 예외 없이 실패 기록
  - 어댑터 캐시 검사 요청에 `if-none-match`와 `cache-control`이 없음
  - CLI(자식 프로세스, `execFile`을 비동기로 실행, `--local`): 정상 스텁 서버 → 종료 코드 0. `/api/health`가 `public`인 스텁 서버 → 종료 코드 1과 `FAIL`, 검사 이름 출력. URL 없음 → 종료 코드 1과 사용법 출력
- [ ] **Step 2: 실패 확인 → 구현 → 통과 확인** — `npx vitest run --config vitest.config.unit.ts scripts/smoke-cloudflare.test.ts`
- [ ] **Step 3: 실제 Worker로 확인** — 빈 포트에서 `npx wrangler dev`를 띄우고 `npm run smoke:cloudflare -- http://127.0.0.1:<port> --local`이 종료 코드 0으로 끝난다. 끝나면 띄운 프로세스를 PID로 종료한다.
- [ ] **Step 4: 커밋** — `feat(deploy): add Cloudflare smoke test`

### Task 6: 배포와 CI 워크플로

**Files:**
- Create: `.github/workflows/deploy-cloudflare.yml`
- Modify: `.github/workflows/translate.yml`, `build-test.yml`, `ci.yml`
- Test: `scripts/deploy-target.test.ts` (Task 4에서 만든 파일에 추가)

**Interfaces:**
- Consumes: Task 4의 스크립트, Task 5의 CLI
- 저장소 변수: `CLOUDFLARE_DEPLOY_ENABLED`, `CLOUDFLARE_SITE_URL`, `VITE_CLARITY_ENABLED`, `VITE_CLARITY_PROJECT_ID`, `TRANSLATIONS_ENABLED`
- 시크릿: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`

- [ ] **Step 1: `deploy-cloudflare.yml` 작성**
  - 트리거 `push`(main), `workflow_dispatch`, `workflow_call`(두 시크릿을 `required: false`로 선언)
  - 최상위 `permissions: contents: read`
  - job `deploy`: `if: vars.CLOUDFLARE_DEPLOY_ENABLED == 'true' && github.ref == 'refs/heads/main'`, `timeout-minutes: 20`, job 수준 `concurrency: { group: deploy-cloudflare, cancel-in-progress: false }`
  - 단계: checkout(`ref: main`) → `actions/setup-node@v4`(`node-version: 24`; wrangler는 22.19 이상 필요) → setup-bun → 시크릿이 비었으면 `::error::`를 출력하고 종료 → `bun install --frozen-lockfile` → `bun run build:cloudflare` → `bunx wrangler deploy --var "TRANSLATIONS_ENABLED:$TRANSLATIONS_ENABLED"` → 스모크 테스트(`CLOUDFLARE_SITE_URL`이 비었으면 `::warning::` 후 건너뜀)
  - `TRANSLATIONS_ENABLED: ${{ vars.TRANSLATIONS_ENABLED || 'true' }}`를 빌드·배포·스모크 단계가 함께 쓰도록 job 환경 변수로 둔다. 시크릿은 확인 단계와 배포 단계에만 전달한다.
  - 빌드 단계의 `env`에 `VITE_CLARITY_ENABLED: ${{ vars.VITE_CLARITY_ENABLED }}`와 `VITE_CLARITY_PROJECT_ID: ${{ vars.VITE_CLARITY_PROJECT_ID }}`를 넣는다. 저장소 변수는 자동으로 환경 변수가 되지 않는다. ID가 비어 있으면 `clarity.ts`가 기본값을 쓴다.
- [ ] **Step 2: `translate.yml` 수정**
  - 커밋 단계에 `id: commit`을 주고 `git push` 바로 다음 줄에서 `echo "pushed=true" >> "$GITHUB_OUTPUT"`를 실행한다.
  - job `translate`에 `outputs:`를 추가하고 그 아래 줄에 `pushed: ${{ steps.commit.outputs.pushed }}`를 쓴다. 중괄호 한 줄 표기는 `${{ }}`와 충돌해 YAML 오류가 난다.
  - 새 job `deploy-cloudflare`: `needs: translate`, `if: ${{ !cancelled() && needs.translate.outputs.pushed == 'true' && github.ref == 'refs/heads/main' }}`, `permissions: contents: read`, `uses: ./.github/workflows/deploy-cloudflare.yml`, `secrets:`에 두 시크릿만 명시
- [ ] **Step 3: CI 수정**
  - `build-test.yml`과 `ci.yml`의 경로 필터에 `wrangler.jsonc`, `_headers`, `.github/workflows/deploy-cloudflare.yml` 추가
  - `build-test.yml`에 job `cloudflare`(`needs: changes`, 같은 `if`) 추가: checkout → setup-node 24 → setup-bun → 캐시 → 설치 → `build:cloudflare` → `wrangler deploy --dry-run` → `wrangler dev --ip 127.0.0.1 --port 8787`을 백그라운드로 실행하고 최대 60초 대기 → 스모크(`--local`) → 실패 시 로그 출력, `always()`로 PID 종료
- [ ] **Step 4: 배포 조건 테스트** — `scripts/deploy-target.test.ts`에 워크플로 파일을 텍스트로 읽는 테스트를 추가한다(YAML 의존성을 추가하지 않는다).
  - `deploy-cloudflare.yml`에 `if: vars.CLOUDFLARE_DEPLOY_ENABLED == 'true' && github.ref == 'refs/heads/main'`이 있고 job은 `deploy` 하나다.
  - `--dry-run`이 없는 `wrangler deploy`는 모든 워크플로 중 `deploy-cloudflare.yml`에 한 번만 나온다.
  - 빌드 단계에 두 Clarity 변수가 전달된다.
  - `translate.yml`의 배포 job은 `!cancelled()`를 쓰고, `secrets: inherit`와 `always()`를 쓰지 않는다.
- [ ] **Step 5: 검증** — `actionlint .github/workflows/{deploy-cloudflare,translate,build-test,ci}.yml`에서 새 오류가 없다(`git stash` 없이 `git show origin/main:<파일>`의 결과와 비교). `git diff origin/main -- .github/workflows/translate.yml`에 기존 단계의 동작 변경이 없다.
- [ ] **Step 6: 커밋** — `ci: deploy to Cloudflare Workers behind a repository variable`

### Task 7: 운영 문서와 기존 문서 갱신

**Files:**
- Create: `docs/cloudflare-deployment.md`
- Modify: `README.md`, `CLAUDE.md`, `.env.example`, `docs/vercel-cpu-optimization.md`, 그리고 "Vercel에서만"을 전제한 주석(`cachePolicy.ts`, `hooks.server.ts`, `bundledSidecars.ts`, `svelte.config.js`)

- [ ] **Step 1: 첫 방문 요청 수 측정** — `wrangler dev`를 브라우저로 처음 열어(빈 캐시) 같은 출처로 나간 요청 수를 센다. 100,000을 이 값으로 나눈 "하루 첫 방문 한도"를 운영 문서에 적고, 측정 조건을 함께 쓴다.
- [ ] **Step 2: 운영 문서 작성** — 다음 절을 둔다.
  1. 구성 요약과 Vercel과의 차이(캐시 헤더 확인 방법 포함)
  2. 최초 설정: API 토큰 권한(해당 계정의 Workers 편집만), 시크릿 2개, 변수 5개의 이름·값·필수 여부
  3. 배포: 자동 배포 경로(`main` 푸시, 번역 커밋), 수동 배포(`workflow_dispatch`, 로컬 `deploy:cloudflare`), 배포 결과 확인(스모크 테스트)
  4. 전환 P2~P5: 각 단계의 명령, 통과 기준, 되돌리는 방법. P4의 `vercel.json` 리다이렉트와 P5의 리다이렉트 전용 설정은 붙여 넣을 수 있는 전체 예시로 쓴다.
  5. 롤백: Spec §8.1의 순서
  6. 커스텀 도메인: `routes` 예시, Rocket Loader·Email Obfuscation·Web Analytics 자동 삽입 끄기, `localStorage`가 이어지지 않는다는 점
  7. 문제 해결: 1102, 1027, 429, `BYPASS`, 번역이 영어로 나올 때
- [ ] **Step 3: 기존 문서 갱신** — README의 라이브 주소는 Vercel로 두고, 번역 커밋이 두 플랫폼에 배포되는 방식과 새 스크립트를 추가한다. CLAUDE.md의 Commands, CI, Analytics(빌드 변수의 위치) 절을 갱신한다.
- [ ] **Step 4: 검증** — 문서에 나온 스크립트·변수·파일 이름이 실제로 있는지 `grep`으로 확인한다. `git grep -niE "vercel" -- src CLAUDE.md README.md`의 결과 중 틀린 설명이 없다.
- [ ] **Step 5: 커밋** — `docs: add Cloudflare deployment runbook`

### Task 8: 전체 검증

- [ ] **Step 1:** `npm run test:unit` → 기존 366개와 새 테스트가 모두 통과
- [ ] **Step 2:** `npx svelte-kit sync && npx svelte-check --tsconfig ./tsconfig.svelte-check.json`과 `npm run check` → 오류 0개
- [ ] **Step 3:** 변경한 파일에 `npx biome check` → 오류 없음
- [ ] **Step 4:** node, Vercel, Cloudflare 빌드와 `wrangler deploy --dry-run` → 모두 성공
- [ ] **Step 5:** node 빌드(`node build`)와 Worker(`wrangler dev`)에 같은 요청을 보낸다. `/api/batches/latest?lang=ko`와 한국어 기사 1건은 상태와 JSON 본문이 같아야 한다(`readCount`처럼 요청 사이에 바뀌는 값은 제외). `/`와 `/latest`는 빌드마다 버전 식별자와 CSP 해시가 달라지므로 상태, `content-type`, `content-security-policy` 존재만 비교한다. node의 `Cache-Control`은 이관 전 문자열과 같아야 한다.
- [ ] **Step 6:** 브라우저로 Worker를 열어 첫 화면, 한국어 기사 펼치기, 새로고침을 확인한다. 콘솔에 새 CSP 오류가 없어야 한다.
- [ ] **Step 7:** Spec §10의 항목을 하나씩 대조한다. 확인하지 못한 항목은 그대로 보고한다.
