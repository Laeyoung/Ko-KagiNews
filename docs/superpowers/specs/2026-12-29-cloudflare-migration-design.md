# Vercel → Cloudflare Workers 이관 — Design Spec

날짜: 2026-12-29
대상: `Laeyoung/Ko-KagiNews` · 브랜치 `feat/cloudflare-migration`

## 1. 배경

- Vercel Hobby 플랜의 Fluid Active CPU 한도(월 4시간)를 계정 전체가 초과했고, ko-kaginews가 가장 많이 썼다(1h 16m, 31%, 2026-07-20 PR #5).
- PR #5(CDN 캐싱)와 PR #8(한국어 뉴스 정적화)로 줄인 뒤, 11월 23일에 "개선 사항을 적용해 보고 Cloudflare 이전을 결정"하기로 보류했다.
- 2026-12-29에 이관을 진행하기로 결정했다.

## 2. 목표

1. 같은 코드베이스를 Cloudflare Workers에 배포할 수 있게 한다. 사용자에게 보이는 기능과 응답은 Vercel과 같아야 한다.
2. 번역 크론이 새 sidecar를 커밋하면 Cloudflare에도 자동으로 배포된다.
3. Vercel에 있던 캐시 특성을 유지한다. 반복 요청은 서버 코드를 실행하지 않고, 배포하면 옛 응답이 남지 않으며, 개인화 응답은 공유 캐시에 저장되지 않는다.
4. 중단 없이 전환하고, 각 단계에서 되돌릴 수 있다.

## 3. 비목표

- SvelteKit 3 업그레이드. Cloudflare 이관 가이드도 메이저 업그레이드와 이관을 함께 하지 말라고 권한다.
- SSR 구조 변경(프리렌더링, HTML에 인라인된 로케일 축소 등). CPU 한도 문제가 실제로 생기면 §9의 후속 조치로 다룬다.
- 업스트림 API, 번역 파이프라인, UI 변경. 예외로 첫 화면의 파비콘 미리 받기는 사용자 요청으로 없앴다(§9).
- PR별 프리뷰 배포. 정리 단계(§8 P5) 전까지는 Vercel 프리뷰가 그대로 동작한다. 그 뒤의 대체 수단은 별도 작업으로 다룬다.
- Vercel 프로젝트 삭제, 도메인 구매, Cloudflare 요금제 변경. 모두 사용자가 결정한다.

## 4. 조사 결과 (2026-12-29 확인)

공식 문서와 임시 복제본에서의 시험 빌드(`wrangler dev`, 실제 workerd)로 확인했다.

| 항목 | 결과 |
|---|---|
| 어댑터 | SvelteKit 2는 `@sveltejs/adapter-cloudflare@^7`이 필요하다. 8 이상은 SvelteKit 3 전용이다. |
| 빌드 | 코드 수정 없이 성공. 업로드 6.3MB(gzip 1.37MB), 정적 파일 약 450개. 한도는 64MiB, 20,000개. |
| 의존성 | `overrides.esbuild: ^0.25.0`이 wrangler의 esbuild(0.28.2)를 0.25.12로 낮추지만 빌드와 dry-run은 통과했다. |
| Node API | 호환성 날짜가 2026-08-04 이후면 `nodejs_compat`이 기본으로 켜진다. `process.env`, `node:fs`, `node:path`가 동작한다. |
| 번역 | `data/translations`는 Worker 파일시스템에 없지만, 번들된 sidecar(`bundledSidecars.ts`)로 한국어 응답이 정상적으로 나왔다. |
| CPU | SSR 약 5ms, 한국어 sidecar 합성은 프록시 대비 약 6ms 추가(Apple Silicon, workerd 프로세스 전체 기준). 무료 플랜 한도는 요청당 10ms다. **배포 후 실측은 이보다 훨씬 높았다(§9).** |
| 시작 시간 | 로컬 프로파일 약 45ms. 한도는 1초. |
| 업스트림 | `kite.kagi.com/api`는 이제 `news.kagi.com/api`로 302 리다이렉트한다. `fetch`가 따라가므로 동작한다. 짧은 시간에 요청을 몰아 보내면 429를 반환한다. |

### 4.1 Vercel CDN과 Workers Cache의 차이

[Workers Cache](https://developers.cloudflare.com/workers/cache/)는 Worker 앞에 놓이는 캐시다. 기본 설정에서 Worker 버전이 캐시 키에 들어가므로 배포할 때마다 빈 캐시로 시작한다. 이는 "프로덕션 배포가 CDN을 비운다"는 현재 전제(`cachePolicy.ts`)와 같다. `workers.dev`에서도 동작한다.

그러나 그대로 켜면 다음 네 가지가 달라진다.

| # | 차이 | 그대로 두면 |
|---|---|---|
| D1 | `max-age`만 있어도 엣지에 저장한다. `Cache-Control`이 없는 200도 2시간 저장한다. 캐시 키에 쿠키가 없다. | 업스트림이 `public, max-age=300`을 붙이는 `/api/search`, `/api/health` 등이 공유 캐시에 들어간다. 쿠키가 있는 요청의 응답이 다른 방문자에게 나갈 수 있다. |
| D2 | `s-maxage`나 `must-revalidate`가 있으면 `stale-while-revalidate`를 무시한다. | 캐시가 만료될 때마다 방문자가 업스트림 응답을 기다린다. |
| D3 | 만료된 항목은 저장된 ETag로 Worker에 조건부 요청을 보낸다. SvelteKit은 304를 만들 때 일부 헤더만 복사한다. | 엣지 전용 캐시 헤더가 304에서 빠져 저장 정책이 유지된다고 보장할 수 없다. 프록시 라우트는 조건부 헤더를 업스트림에 그대로 전달하므로 업스트림이 준 304가 캐시까지 올라올 수 있다. |
| D4 | 어댑터가 생성한 Worker도 별도로 Cache API(`caches.default`)에 응답을 저장한다. 키는 URL뿐이고 버전이 없다. | 커스텀 도메인에서는 배포 후에도 옛 응답이 나가고, D1의 누출이 이 캐시에서도 생긴다. `workers.dev`에서는 저장되지 않아 도메인을 붙인 뒤에야 드러난다. |

D4는 어댑터 7.2.10 소스(`files/worker.js`)와 로컬 실행(두 번째 `/` 요청이 `CF-Cache-Status: HIT`)으로 확인했다. 어댑터는 `Cache-Control`에 `private`, `no-cache`, `no-store` 중 하나가 있으면 저장하지 않는다.

## 5. 결정

| 주제 | 결정 | 이유 |
|---|---|---|
| 제품 | Workers + Static Assets (Pages 아님) | Cloudflare가 신규 프로젝트에 권하는 방식이고 Workers Cache를 쓸 수 있다. |
| CLI | `wrangler` + `wrangler.jsonc` | 어댑터 7은 wrangler 설정 파일을 읽는다. |
| 엣지 캐시 | Workers Cache | 배포별로 캐시가 분리되고 도메인 없이도 동작한다. Cache API는 `workers.dev`에서 동작하지 않고, 배포해도 비워지지 않는다. |
| 배포 | GitHub Actions에서 `wrangler deploy` | 설정이 저장소에 남아 리뷰할 수 있고, 변수 하나로 켜고 끌 수 있다. Workers Builds는 대시보드 연결이 필요하다. |
| 전환 방식 | Vercel과 병행 운영 후 전환 | 새 배포를 검증하는 동안 기존 사이트에 영향이 없다. |
| 기본 어댑터 | `node` 유지 | CI 스모크 테스트와 README의 셀프호스팅 안내가 `node build`를 쓴다. |

**감수하는 점:** Workers Cache를 켜면 평소 무료인 정적 파일 요청도 요청 수에 포함된다. 무료 플랜은 하루 100,000건이며, 넘으면 오류 1027을 반환한다. 해시가 붙은 파일은 브라우저가 1년 캐시하므로 주로 첫 방문이 한도를 쓴다. 첫 방문의 실제 요청 수는 구현 중 측정해 운영 문서에 적는다.

## 6. 설계

### 6.1 어댑터 선택 — `svelte.config.js`

- `DEPLOY_TARGET=cloudflare`이면 Cloudflare 어댑터, 아니고 `VERCEL`이 있으면 Vercel 어댑터, 둘 다 아니면 node 어댑터를 쓴다.
- Cloudflare 어댑터는 `wrangler`를 불러오므로, 해당 타깃일 때만 동적 `import()`로 읽는다. 테스트, 타입 검사, Vercel 빌드가 `wrangler`에 의존하지 않게 하기 위해서다.
- `package.json` 스크립트:
  - `build:cloudflare`: 기존 `prepare-static-news.mjs` 실행 후 `DEPLOY_TARGET=cloudflare vite build`
  - `preview:cloudflare`: `wrangler dev`
  - `deploy:cloudflare`: `wrangler deploy`
  - `smoke:cloudflare`: §7의 스모크 스크립트
- devDependencies에 `@sveltejs/adapter-cloudflare@^7`과 `wrangler@^4`를 추가한다. CI는 `bun.lock`, README는 npm을 쓰므로 두 잠금 파일을 모두 갱신하되 기존 패키지의 버전은 바꾸지 않는다. 예외는 `package-lock.json`의 `ws`(8.21.0 → 8.23.1) 하나다. wrangler의 miniflare가 이 버전을 정확히 요구해 함께 올라가며, 앱 코드는 `ws`를 직접 불러오지 않는다. 무관한 패키지까지 바꾸는 `npm install -D` 대신 `bun add -d`와 `npm install --package-lock-only`를 쓴다.

### 6.2 Worker 설정 — `wrangler.jsonc`

- `name: ko-kaginews`, `main: .svelte-kit/cloudflare/_worker.js`
- `compatibility_date: 2026-12-15` (설치한 workerd가 지원하는 범위)
- `assets`: `binding: ASSETS`, `directory: .svelte-kit/cloudflare`. 정적 파일을 먼저 찾는 기본 동작을 유지한다.
- `cache.enabled: true`. `cross_version_cache`는 켜지 않는다.
- `observability.enabled: true`
- `workers_dev: true`
- 계정 ID, 토큰, 도메인은 넣지 않는다. 도메인은 §8 P3에서 정한 뒤 `routes`로 추가한다.

`.gitignore`에 `.wrangler/`와 `.dev.vars*`를 추가한다.

### 6.3 캐시 정책 — `cachePolicy.ts`, `hooks.server.ts`

경로별 TTL은 지금 값을 유지하고, 같은 정책을 플랫폼에 맞는 헤더로 바꾸는 부분만 나눈다.

- `cachePolicyFor(method, pathname)`는 `{ browserMaxAge, edgeTtl, swr }` 또는 `null`을 반환한다.
- `cacheControlFor()`는 이 정책을 현재의 Vercel용 문자열로 바꾼다. **Vercel과 node의 출력은 지금과 한 글자도 다르지 않아야 한다.**
- Cloudflare에서는 `applyCloudflareCacheHeaders()`가 다음과 같이 헤더를 정한다.

| 응답 | `Cloudflare-CDN-Cache-Control` | `Cache-Control` |
|---|---|---|
| 정책이 있고 저장 조건을 만족, 브라우저 0초 | `public, max-age=<edgeTtl>, stale-while-revalidate=<swr>, stale-if-error=<swr>` | `public, no-cache` |
| 정책이 있고 저장 조건을 만족, 이미지·파비콘 | 위와 같음 | `public, max-age=86400` |
| 그 밖의 모든 응답 | `no-store` | 공유 캐시 금지로 바꾼 원래 값 |

- 저장 조건은 지금과 같다. 상태가 200이고, `Set-Cookie`가 없고, 요청에 쿠키나 `Authorization`이 없어야 한다(배치 API에서 Clarity 쿠키 제외 규칙 포함).
- "공유 캐시 금지로 바꾼 값": 이미 `private`, `no-cache`, `no-store`가 있으면 그대로 둔다. 없으면 `public`과 `s-maxage`를 지우고 `private`을 붙인다. 헤더가 없으면 `private, no-cache`로 한다. 브라우저 캐시 시간은 유지된다.
- `Cloudflare-CDN-Cache-Control`은 우선순위가 가장 높고 방문자에게 전달되지 않는다. 정책에 없는 모든 응답을 `no-store`로 막아 D1을 해결한다. `s-maxage` 없이 `max-age`를 써서 D2를 해결한다. 이때 `stale-if-error`를 적지 않으면 Worker가 5xx를 내는 동안 만료된 응답을 기한 없이 내보내므로, `stale-while-revalidate`와 같은 기간으로 제한한다. 짧은 장애는 가려 주고, 길어지면 오류가 드러난다. `Cache-Control`에 `no-cache`나 `private`이 들어가 D4를 해결한다. 이미지·파비콘은 어댑터 캐시에 저장될 수 있지만, URL별로 내용이 바뀌지 않으므로 문제가 없다.
- D3은 저장 대상 응답의 강한 ETag를 약한 ETag(`W/"…"`)로 바꿔 해결한다. SvelteKit은 요청의 `W/`를 떼고 응답 ETag와 비교하므로 일치하지 않아 항상 전체 200을 반환한다. 엣지에 저장된 응답에 대한 브라우저의 조건부 요청은 Cloudflare가 304로 처리한다.
- 프록시 라우트의 304는 SvelteKit이 아니라 업스트림에서 올 수 있으므로 따로 막는다. `createProxy`는 GET·HEAD 요청의 `If-None-Match`와 `If-Modified-Since`를 업스트림에 보내지 않는다. Cloudflare(workerd)에서는 304가 그대로 나가면서 `no-store`가 붙어 저장 정책이 깨지고, Node(Vercel 포함)에서는 `new Response(빈 본문, { status: 304 })`가 예외를 던져 500이 된다. 두 런타임에서 직접 확인했다. 따라서 이 변경은 모든 플랫폼에 적용한다. 2026-12-29에 확인한 업스트림 경로는 `ETag`와 `Last-Modified`를 보내지 않아 현재 응답은 달라지지 않는다.
- Cloudflare 여부는 어댑터가 제공하는 `event.platform.caches`의 존재로 판단한다. 판단이 틀리면 D1이 되살아나므로, 빌드된 Worker를 대상으로 하는 스모크 테스트(§7)로 확인한다.
- 응답 헤더가 불변일 수 있으므로 Cloudflare 경로에서는 `new Response(response.body, response)`로 복사한 뒤 수정한다.

### 6.4 정적 파일 헤더 — `_headers`

`vercel.json`의 규칙을 저장소 루트의 `_headers`로 옮긴다. 어댑터가 이 파일을 복사하고 `/_app/immutable/*` 규칙을 덧붙인다. `static/_headers`에 두면 어댑터가 빌드를 중단한다.

```txt
/news/*
  Cache-Control: public, max-age=31536000, immutable
/news/manifest.json
  ! Cache-Control
  Cache-Control: public, max-age=0, must-revalidate
```

**없는 `/_app/immutable/*` 파일은 `no-store`로 응답한다.** `_headers` 규칙은 상태 코드와 무관하게 적용되므로, 어댑터는 없는 파일에도 1년짜리 `immutable`이 붙은 404를 보낸다. 배포가 전파되는 동안 새 HTML을 받은 브라우저가 아직 이전 버전인 곳에 새 파일을 요청하면 이 404를 저장해, 그 방문자의 화면이 계속 깨진다. Vercel은 이 경우 `no-store`를 보낸다. 상위 버전 어댑터에는 수정이 있지만 SvelteKit 3이 필요하므로, 빌드할 때 `scripts/uncached-missing-assets.mjs`가 같은 수정을 적용한다. 어댑터 코드가 예상과 다르면 빌드를 중단한다.

### 6.5 번역 로그 — `translations.ts`

Worker에는 `data/translations`가 없어 첫 요청마다 "Korean will fall back to English" 경고가 남는데, 실제로는 번들된 sidecar를 쓴다. 디렉터리가 없을 때 번들된 sidecar가 있으면 그 개수를 정보 로그로 남기고, 없을 때만 경고한다. 읽는 순서와 결과는 바꾸지 않는다.

### 6.6 배포 — GitHub Actions

`GITHUB_TOKEN`으로 푸시한 커밋은 다른 워크플로를 실행하지 않는다. 번역 크론의 커밋이 여기에 해당하므로 `on: push`만으로는 번역이 배포되지 않는다. (Vercel은 GitHub 앱의 웹훅을 받아 영향이 없었다.)

**새 워크플로 `.github/workflows/deploy-cloudflare.yml`**

- 트리거: `push`(main), `workflow_dispatch`, `workflow_call`
- 실행 조건: 저장소 변수 `CLOUDFLARE_DEPLOY_ENABLED == 'true'`이고 ref가 `main`일 때만. 변수를 설정하기 전에는 병합해도 아무 일도 하지 않는다.
- 항상 `ref: main`의 최신 커밋을 체크아웃한다. 번역 실행에서 호출되면 `github.sha`가 번역 커밋 **이전**을 가리키기 때문이다.
- 동시성 그룹 `deploy-cloudflare`, 진행 중인 배포는 취소하지 않는다. 매번 최신 `main`을 배포하므로 대기 중인 실행이 교체되어도 결과는 같다.
- 단계: 의존성 설치(`--frozen-lockfile`) → `build:cloudflare` → `wrangler deploy` → 배포 URL 스모크 테스트
- 시크릿: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`. 배포 단계의 환경 변수로만 전달한다. `on.workflow_call.secrets`에는 `required: false`로 선언해, 시크릿을 등록하기 전에도 호출 자체가 실패하지 않게 한다. 배포가 켜져 있는데 시크릿이 비어 있으면 배포 단계 전에 명확한 오류로 끝낸다.
- 빌드 변수: 저장소 변수 `VITE_CLARITY_ENABLED`, `VITE_CLARITY_PROJECT_ID`, `TRANSLATIONS_ENABLED`(기본 `true`). `TRANSLATIONS_ENABLED`는 빌드 환경과 `wrangler deploy --var`에 함께 전달해 정적 스냅샷과 런타임 합성이 같은 값을 쓰게 한다.
- 스모크 대상 URL은 저장소 변수 `CLOUDFLARE_SITE_URL`로 받고, 비어 있으면 경고를 남기고 건너뛴다.

**`translate.yml` 변경**

- 커밋 단계가 실제로 푸시했는지를 job 출력 `pushed`로 내보낸다.
- 새 job이 `needs: translate`로 배포 워크플로를 호출한다. 조건은 `!cancelled() && needs.translate.outputs.pushed == 'true' && github.ref == 'refs/heads/main'`이다. 번역 job은 일부만 성공해도 sidecar를 푸시한 뒤 실패로 끝나므로, 앞 job이 실패해도 실행되는 조건이 필요하다. `always()`는 실행을 취소해도 배포 job을 돌려 §8.1의 롤백을 방해하므로 쓰지 않는다.
- 재사용 워크플로는 호출한 쪽의 시크릿을 자동으로 받지 않는다. 호출 job에서 두 시크릿만 `secrets:`로 명시해 넘긴다. `secrets: inherit`는 `GEMINI_API_KEY`까지 넘기므로 쓰지 않는다.
- 호출하는 job의 권한은 `contents: read`로 제한한다.

**`build-test.yml`, `ci.yml` 변경**

- 경로 필터에 `wrangler.jsonc`, `_headers`, `deploy-cloudflare.yml`을 추가한다.
- `build-test.yml`에 Cloudflare 빌드 → `wrangler deploy --dry-run` → `wrangler dev` 스모크 테스트를 실행하는 job을 추가한다. 인증이 필요 없으므로 모든 PR에서 실행된다.

### 6.7 문서

- `docs/cloudflare-deployment.md`: 최초 설정, 배포, 전환, 롤백, 문제 해결을 담은 운영 문서
- `README.md`, `CLAUDE.md`: 배포 구조, 스크립트, 환경 변수. 실제로 전환하기 전까지 라이브 주소는 Vercel로 둔다.
- 코드 주석 중 "Vercel에서만"을 전제로 한 설명을 고친다.

## 7. 검증

**단위 테스트**

- 기존 `cachePolicy.test.ts`, `hooks.server.test.ts`는 수정 없이 통과한다(Vercel·node 출력 불변).
- Cloudflare 경로: 저장 대상(`stale-if-error`가 유한한 값인지 포함), 쿠키·`Authorization` 요청, `Set-Cookie` 응답, 200이 아닌 응답, 정책 없는 경로, `Cache-Control` 없는 응답, 중복된 `public` 지시자, ETag 약화
- `createProxy`: 조건부 요청이 들어와도 업스트림 요청에 `If-None-Match`와 `If-Modified-Since`가 없다. 다른 헤더는 그대로 전달된다.
- 번역 로그의 두 분기

**스모크 스크립트 — `scripts/smoke-cloudflare.mjs <baseUrl> [--local]`**

- `/`: 200, HTML, CSP 헤더, 약한 ETag. ETag를 보내는 조건부 요청에 로컬은 200을 반환한다.
- 없는 `/_app/immutable/*` 파일: 404이고 `Cache-Control: no-store`다.
- `/api/batches/latest?lang=ko`: 200, 배치 ID
- `/news/manifest.json`: 200이고 JSON이다. 항목이 있으면 그중 하나의 정적 JSON이 200이고 `immutable`이며, 같은 배치의 API 응답에 한글이 있는지 확인한다. 항목이 없으면 이 검사를 건너뛴다. `TRANSLATIONS_ENABLED=false`면 정상이고, 번역이 켜져 있으면 경고를 남기되 실패로 처리하지 않는다(맞는 스냅샷이 없어도 사이트는 API로 동작한다).
- `/api/health`: `Cache-Control`에 `public`이 없다.
- `--local`: `Cloudflare-CDN-Cache-Control` 값을 직접 확인한다(로컬에서는 제거되지 않는다).
- 원격: `/`를 두 번 요청해 두 번째 `CF-Cache-Status`가 `HIT` 또는 `UPDATING`인지 확인한다. 배포 직후에는 `BYPASS`가 나올 수 있으므로 간격을 두고 재시도한다.

업스트림의 요청 제한을 피하도록 요청은 순차로 보내고 개수를 최소로 한다.

**로컬에서 확인할 수 없는 것:** `wrangler dev`는 Workers Cache를 재현하지 않는다. 캐시 적중, 실제 CPU 사용량, Cloudflare에서의 업스트림 접근은 첫 배포(§8 P2)에서 확인한다.

## 8. 전환 절차

| 단계 | 내용 | 담당 | 되돌리기 |
|---|---|---|---|
| P1 | 브랜치 병합. 배포 변수가 없으므로 Cloudflare 배포는 실행되지 않고 Vercel이 계속 서비스한다. | 사용자 승인 | revert |
| P2 | Cloudflare API 토큰과 계정 ID를 GitHub 시크릿에 등록하고 변수를 켠 뒤 수동 배포한다. `workers.dev` 주소로 검증한다. | 사용자 | 변수를 끈다 |
| P3 | 최종 도메인을 정한다. 커스텀 도메인이면 `wrangler.jsonc`에 `routes`를 추가한다. | 사용자 결정 | `routes`를 제거하고 배포한 뒤 대시보드에서 도메인 삭제 |
| P4 | `vercel.json`에 새 주소로 보내는 임시 리다이렉트(307)를 추가한다. PR 프리뷰까지 넘어가지 않도록 `has: [{ "type": "host", "value": "ko-kaginews.vercel.app" }]`로 운영 주소에만 적용한다. README의 라이브 주소와 GitHub 홈페이지를 바꾼다. | 사용자 승인 | §8.1 |
| P5 | P4 이후 7일 동안 통과 기준을 지키면 Vercel 어댑터와 Vercel 전용 코드를 제거하고 리다이렉트만 남긴다. 어댑터 없이 SvelteKit을 빌드하면 Vercel 배포가 실패하므로, `vercel.json`을 리다이렉트 전용(`framework: null`, 앱을 빌드하지 않는 `buildCommand`, 별도 `outputDirectory`)으로 바꾼다. | 후속 PR | revert |

**이번 브랜치의 범위는 P1까지의 코드와 P2~P5의 운영 문서다.** P2부터는 사용자의 Cloudflare 계정 인증이 필요하다.

**P2 통과 기준** — 이 단계에는 실제 방문자가 없으므로 정해진 점검으로 판단한다.

- 원격 스모크 테스트를 1시간 간격으로 5회 실행해 모두 통과한다. 이 요청들에 429, 오류 1102, 5xx가 없다.
- 번역 크론이 만든 커밋이 자동으로 배포된다(1회 이상).
- Workers 대시보드의 Metrics에서 CPU 시간 P99가 요금제 한도보다 낮고, "Exceeded CPU Limit" 오류가 0건이다.

**P4 이후 재확인 기준** — 실제 트래픽에서만 드러나는 문제를 24시간 뒤와 7일 뒤에 확인한다.

- Metrics: CPU 초과 오류 0건, 하루 요청 수 70,000건 미만(무료 플랜 한도의 70%)
- Workers Logs: 응답 상태가 429인 요청의 비율이 1% 미만. 프록시는 업스트림의 429를 그대로 전달하므로 응답 상태로 확인할 수 있다.
- 기준을 벗어나면 §9의 대응을 적용하고, 서비스가 불가능한 수준이면 §8.1을 따른다.

### 8.1 전환 후 롤백

P4 이후에는 방문자의 설정이 새 주소에 쌓이므로, Vercel로 되돌리기보다 Cloudflare 안에서 이전 버전으로 되돌리는 것을 우선한다.

1. 저장소 변수 `CLOUDFLARE_DEPLOY_ENABLED`를 끄고, 진행 중이거나 대기 중인 배포 실행과 `Translate daily batch` 실행을 모두 취소한다. 번역 실행은 새 배치를 최대 140분 기다린 뒤 배포 job을 만들기 때문에, 배포 실행만 취소하면 문제가 있는 `main`이 다시 배포될 수 있다.
2. `wrangler rollback`으로 정상 버전으로 되돌린다.
3. `main`에서 문제가 된 커밋을 되돌린다.
4. 변수를 다시 켜고 수동으로 배포한 뒤 스모크 테스트를 확인한다. 1단계에서 번역 실행을 취소했다면 `Translate daily batch`를 수동으로 실행한다.

변수를 끈 동안에는 새 번역이 배포되지 않는다. Cloudflare 자체를 쓸 수 없을 때만 P4의 리다이렉트 커밋을 되돌려 Vercel로 복귀한다. P5까지 마쳤다면 Vercel에서 앱을 빌드할 수 없는 상태이므로 P5 PR을 먼저 되돌린 뒤 P4 커밋을 되돌린다. 이 경우 방문자는 옛 주소에 남아 있던 설정을 다시 보게 된다.

## 9. 위험과 대응

| 위험 | 대응 |
|---|---|
| 무료 플랜의 CPU 10ms 초과(오류 1102) | Workers Cache로 실행 횟수를 줄인다. 2026-12-29에 무료 플랜 계정에서 실측한 결과 캐시되지 않은 페이지의 중앙값은 24ms, 최댓값은 135ms였다(56건 중 53건이 10ms 초과, 오류 1102는 0건). P2 기준을 통과하지 못하므로, P4 전에 페이지를 정적 HTML로 바꾸는 작업을 별도 PR로 진행한다. 그래도 넘으면 Workers Paid(월 $5)로 올린다. |
| 주소가 바뀌면 브라우저의 `localStorage`(설정, 읽음 기록)가 이어지지 않는다 | `vercel.app` 주소는 옮길 수 없으므로 피할 수 없다. 두 번 잃지 않도록 P4 전에 최종 도메인을 확정한다. |
| 업스트림이 Workers의 공유 IP를 제한 | P2에서 확인한다. 문제가 있으면 전환하지 않는다. |
| 하루 100,000건 초과 | 첫 화면에서 모든 기사 출처의 파비콘을 미리 받던 동작을 없앴다(첫 방문 요청 739건 → 75건). 아이콘은 기사를 열 때 받는다. P2 이후 사용량을 확인한다. 가까워지면 유료 플랜으로 올린다. |
| 커스텀 도메인에서 Cloudflare가 스크립트를 삽입해 CSP와 충돌 | 운영 문서에 Rocket Loader, Email Obfuscation, Web Analytics 자동 삽입을 끄도록 적는다. |
| 배포 토큰 유출 | 토큰 권한을 해당 계정의 Workers 편집으로 제한한다. PR 워크플로에는 시크릿을 전달하지 않는다. |
| 두 플랫폼에 다른 버전이 배포됨 | 둘 다 `main` 최신 커밋을 배포한다. 병행 기간에만 생기는 짧은 차이는 허용한다. |

## 10. 완료 기준 (이 브랜치)

- [x] `npm run build`와 `VERCEL=1` 빌드가 이전과 같은 어댑터로 성공한다.
- [x] `npm run build:cloudflare`와 `wrangler deploy --dry-run`이 성공한다.
- [x] `wrangler dev`에서 스모크 스크립트(`--local`)가 통과한다.
- [x] 단위 테스트와 타입 검사가 통과한다(이관 전 기준: 366개 통과, 1개 건너뜀, 타입 오류 0개). 기존 테스트는 수정하지 않는다.
- [x] 이번에 변경한 파일이 `biome check`를 통과한다. 저장소 전체는 이관 전부터 통과하지 않으므로 기존 위반은 고치지 않는다.
- [x] 배포 변수가 없을 때 새 워크플로가 배포하지 않는다.
- [x] 운영 문서만 보고 P2~P5를 진행할 수 있다.
