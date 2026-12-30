# 페이지 서버 렌더링 제거 — Design Spec

날짜: 2026-12-29
대상: `Laeyoung/Ko-KagiNews` · 브랜치 `feat/static-html-shell`
관련: [Cloudflare 이관 설계](2026-12-29-cloudflare-migration-design.md) §9, [운영 문서](../../cloudflare-deployment.md)

## 1. 배경

Cloudflare 무료 플랜은 요청 하나에 CPU를 10ms까지 허용한다. 2026-12-29에 무료 플랜 계정에 배포해 재 보니 캐시되지 않은 페이지의 중앙값이 24ms, 최댓값이 135ms였다. 방문자를 옮기기 전에(P4, 2027-01-05 무렵) 이 값을 한도 안으로 낮춰야 한다.

페이지를 서버에서 렌더링해서 얻는 것은 거의 없다.

- `/contribute`를 빼면 서버가 만드는 본문은 **로딩 화면뿐**이다. 기사와 카테고리는 모두 브라우저가 `/news/`와 `/api/`에서 불러온다.
- 페이지별 메타 태그도 없다. 어느 주소든 제목은 `app.html`의 "코-Kagi 뉴스"다.
- HTML 160KB 가운데 대부분이 `+layout.server.ts`가 넣는 한국어 UI 문구다. 요청마다 이 문구를 직렬화하고 CSP 해시를 계산한다. 이 파일은 17개 언어 문구(약 3MB)를 모두 불러오므로 Worker가 새로 뜰 때 더 느리다.
- 브라우저는 HTML에 같은 문구가 있는데도 `/api/locale/ko`를 다시 받는다.

`/api/sse/batches`도 문제다. 새 배치 알림용 연결인데 이 저장소에는 해당 API가 없다. 주소가 `[batchId]/[categoryId]/[storyIndex]` 라우트에 걸려 일반 HTML 페이지가 200으로 나가고, 브라우저는 이벤트 스트림이 아니므로 오류로 처리한다. 방문자마다 첫 연결과 재시도 10번이 모두 이렇게 끝나고, 그때마다 페이지를 렌더링한다(중앙값 38ms).

## 2. 목표

1. 배포된 Worker에서 캐시되지 않은 페이지와 404 응답의 CPU 시간이 **P99 10ms 미만**이다.
2. 방문자에게 보이는 화면과 동작이 지금과 같다. 첫 화면(로딩 화면)은 지금보다 늦게 뜨지 않는다.
3. 방문자 한 명이 만드는 요청이 줄어든다(알림 재시도, 중복된 문구 요청).
4. Cloudflare, Vercel, node 빌드가 같은 코드로 같은 결과를 낸다.

## 3. 비목표

- 기사 본문을 HTML에 넣기, 페이지별 메타 태그, 검색 노출 개선
- 새 배치 알림 기능 되살리기. 업스트림에는 `/api/sse/batches`가 있지만, 중계하면 방문자마다 연결을 계속 열어 둬야 한다. 한국어 번역은 배치가 나온 뒤에 만들어지므로 알림 시점도 맞지 않는다.
- 단축 링크(`/s/[code]`)가 항상 `/`로 가는 기존 버그
- `/api/locale/[lang]`, 이미지·아이콘 프록시의 최적화. 실측에서 한도를 거의 넘지 않았다.

## 4. 방법 비교

| 방법 | 장점 | 단점 |
|---|---|---|
| **A. `ssr = false`로 껍데기 HTML만 응답 (선택)** | 바꾸는 코드가 적고 세 플랫폼에서 똑같이 동작한다. 캐시와 CSP 헤더도 지금 코드가 그대로 처리한다. | Worker가 실행되므로 CPU가 0은 아니다. |
| B. 빌드할 때 만든 HTML 파일을 정적 파일로 제공 | Worker를 실행하지 않는다. | 주소가 무한한 경로(`/world/2026122811/제목`)는 플랫폼마다 다른 대체 규칙이 필요하다(`not_found_handling`, `vercel.json` rewrites). CSP의 `frame-ancestors`는 `<meta>`로 넣을 수 없어 헤더도 따로 관리해야 한다. 없는 주소의 404도 사라진다. |
| C. SSR을 유지하고 문구만 HTML에서 제거 | 로딩 화면이 그대로다. | 컴포넌트 렌더링과 모듈 로딩 비용이 남는다. |

시험 빌드를 `wrangler dev`로 띄우고 workerd 프로세스의 CPU 시간을 쟀다(요청 100~200건 평균).

| 요청 | 현재 | A |
|---|---|---|
| 정적 파일(기준값) | 1.2ms | 1.3ms |
| 페이지 | 4.6ms | 1.9ms |
| `/api/sse/batches`(HTML 페이지로 응답) | 4.7ms | 1.8ms |
| HTML 크기(gzip) | 160KB(54KB) | 2.8KB(1.3KB) |

기준값을 빼면 3.4ms가 0.6ms로, 약 5~6배 줄어든다. 같은 비율이면 배포 환경의 중앙값 24ms는 4~5ms가 된다. 실제 값은 배포해서 확인한다(§8).

같은 시험 빌드에 간단한 로딩 화면을 넣고 Chrome으로 비교했다(3회 중앙값).

| 환경 | 첫 화면 표시 | 앱이 첫 데이터를 요청하는 시점 |
|---|---|---|
| 느린 모바일, 첫 방문 | 996 → 192ms | 5,496 → 5,722ms |
| 느린 모바일, 재방문 | 240 → 200ms | 557 → 342ms |
| 빠른 인터넷, 첫 방문 | 124 → 60ms | 525 → 582ms |

첫 방문에서 앱 시작이 0.06~0.2초 늦는 것은 껍데기 HTML이 페이지용 JS를 미리 알려 주지 못하기 때문이다. 첫 화면이 훨씬 빨리 뜨므로 받아들인다.

## 5. 설계

### 5.1 렌더링 끄기

`src/routes/+layout.server.ts`를 지우고 `src/routes/+layout.ts`를 만든다.

- `export const ssr = false`
- `load`는 `{ locale: 'ko', strings }`를 돌려준다. `strings`는 `$lib/locales/ko.json`을 직접 import한다. `$lib/locales`(17개 언어)를 import하면 전부 브라우저 번들에 들어가므로 쓰지 않는다.

문구는 해시가 붙은 JS 파일에 들어가 브라우저가 1년 동안 보관한다. `ssr = false`이면 SvelteKit이 이 모듈을 서버 번들에서 빼므로 서버에서는 불러오지 않는다.

### 5.2 서버 `load` 정리

`ssr = false`에서는 서버 `load`가 남아 있으면 브라우저가 `__data.json`을 추가로 요청한다. 빈 객체만 돌려주는 다음 파일을 지운다.

- `src/routes/[batchId]/+page.server.ts`
- `src/routes/[batchId=batchId]/+page.server.ts`
- `src/routes/[batchId=batchId]/[categoryId=categoryId]/+page.server.ts`

**없는 `.xml`, `.json` 파일의 404를 유지한다.** 지금은 위의 `load`가 처리한다. 대신 최상위 경로의 `*.xml`, `*.json`에만 맞는 param matcher `dataFile`과 `src/routes/[file=dataFile]/+server.ts`를 만들어 본문이 짧은 404를 돌려준다. 실제로 있는 파일(`/manifest.json` 등)은 플랫폼이 먼저 제공하므로 영향이 없다.

`src/routes/s/[code]/+page.server.ts`에는 `export const ssr = true`를 넣는다. 그래야 지금처럼 HTTP 리다이렉트로 응답한다.

### 5.3 로딩 화면

`src/app.html`의 `<body>`에 `SplashScreen.svelte`와 같은 모양의 정적 로딩 화면(`#boot-splash`)을 넣는다.

- 앱의 CSS가 오기 전에 보여야 하므로 필요한 스타일을 `<style>`로 함께 넣는다. CSP의 `style-src`는 이미 `'unsafe-inline'`을 허용한다.
- 다크 모드는 기존 테마 스크립트가 붙이는 `html.dark`를 따른다. 밝은 테마용과 어두운 테마용 이미지는 CSS 배경으로 넣어 필요한 것만 받는다.
- 그림은 지금처럼 처음부터 돈다. 느린 모바일에서는 앱이 뜰 때까지 5초 넘게 걸리므로 멈춰 있으면 고장 난 것처럼 보인다. `@keyframes`의 이름과 내용, 시간, `cubic-bezier`, 반복은 `src/styles/index.css`와 같게 한다. 앱으로 넘어갈 때 각도가 튀지 않도록, `SplashScreen`이 마운트될 때 `#boot-splash`에서 이름이 같은 애니메이션의 `startTime`을 가져와 맞춘다(Web Animations API, 지원하지 않으면 건너뛴다).
- 루트 레이아웃의 `onMount`에서 가장 먼저 `#boot-splash`를 지운다. 이때 `SplashScreen`이나 해당 페이지가 이미 그 위에 그려져 있으므로 빈 화면이 보이지 않는다.
- 문구는 `ko.json`에서 복사한 값이다. 둘이 달라지지 않도록 단위 테스트로 비교한다.

UI 언어를 한국어가 아닌 언어로 바꾼 방문자에게 로딩 화면이 잠시 한국어로 보이는 것은 지금과 같다.

### 5.4 중복된 문구 요청 제거

`language.initStrings()`는 받은 문구가 한국어라는 것을 상태에 기록하고(`currentLocale = 'ko'`), UI 언어가 `ko`나 `default`이면 `/api/locale/ko`를 요청하지 않는다. 다른 언어는 한 번만 받아 온다. 지금은 직접 호출과 바로 뒤의 `$effect`가 같은 문구를 두 번 요청하므로 직접 호출을 지우고 `$effect`만 남긴다. 다른 언어를 쓰다가 한국어로 돌아오면 이미 가진 문구를 쓴다. 이때 앞서 요청한 다른 언어의 문구가 늦게 도착해 한국어를 덮어쓰지 않도록, 응답이 왔을 때 선택된 언어가 바뀌어 있으면 버린다.

### 5.5 새 배치 알림 연결 제거

`src/lib/services/batchNotificationService.ts`와 `usePageSetup.svelte.ts`의 구독 코드를 지운다. 이 저장소에서는 한 번도 연결된 적이 없으므로 사라지는 기능은 없다. 업스트림과 함께 관리하는 locale 파일의 `notification.newBatch.*` 문구는 그대로 둔다.

이미 열려 있는 옛 버전의 탭은 계속 `/api/sse/batches`를 요청하지만, 5.1 덕분에 응답이 가벼워진다.

## 6. 그대로인 것

- 캐시 정책과 헤더(`hooks.server.ts`, `cachePolicy.ts`), CSP 규칙, 라우트 구조, 주소
- 없는 주소에 들어가면 404 상태로 응답하고 브라우저가 홈으로 보내는 동작
- 번역과 뉴스 스냅샷 파이프라인

**받아들이는 차이 두 가지**

- 최상위의 없는 `.xml`, `.json` 주소를 브라우저로 직접 열면 홈으로 가지 않고 짧은 404 문구가 보인다. 이런 주소는 주로 봇이 요청한다.
- `/contribute`는 지금은 HTML에 내용이 들어 있어 바로 보인다. 바꾼 뒤에는 앱이 뜰 때까지 다른 페이지와 같은 로딩 화면이 보인다.

## 7. 오류 처리

- **JS를 받지 못하거나 실행이 실패하면** 로딩 화면이 계속 보인다. 지금도 같다.
- **배포 직후 옛 HTML이 없는 JS를 가리키는 경우**의 처리도 지금과 같다(404는 캐시하지 않음).

## 8. 검증

**단위 테스트**

- `+layout.ts`: `ssr`이 `false`이고 `load`가 한국어 문구를 돌려준다.
- `dataFile` matcher와 라우트: `.xml`, `.json`은 404, 나머지는 해당 없음.
- `language`: `ko`와 `default`에서는 요청이 없고, `en`에서는 한 번 요청하며, `en`에서 `ko`로 돌아오면 요청 없이 한국어 문구가 된다. 그 뒤에 도착한 `en` 응답은 무시한다.
- `app.html`: 로딩 화면 문구가 `ko.json`과 같고, `@keyframes`와 `animation` 값이 `index.css`와 같다. 루트 레이아웃이 마운트되면 `#boot-splash`가 사라진다.

**스모크 테스트**(`scripts/smoke-cloudflare.mjs`, CI와 배포 후에 실행)

- 홈 HTML에 `id="boot-splash"`가 있고, 서버 렌더링을 했을 때만 들어가는 `node_ids`가 없으며, 크기가 20KB 이하다. `ssr = false`를 지운 빌드에서 이 검사가 실패하는지 한 번 확인한다.
- 없는 `.xml` 파일이 404다.
- `/s/<없는 코드>`가 3xx와 `Location: /`로 응답한다.
- `scripts/smoke-cloudflare.test.ts`의 정상 응답 예시를 새 검사에 맞게 고치고, 검사마다 실패하는 경우를 테스트로 추가한다.

**브라우저**(로컬 Worker, node 빌드)

- 홈, 카테고리, 기사 링크, 지난 배치, `/about`, `/contribute`, 없는 주소, 다크 모드, 영어 UI를 열어 지금 배포된 사이트와 비교한다.
- 첫 방문에서 `/api/sse/batches`, `/api/locale/ko`, `__data.json` 요청이 없다. 첫 방문의 Worker 요청 수를 바꾸기 전후로 센다.
- 바꾸기 전후 빌드를 같은 조건(느린 모바일, 빠른 인터넷)에서 비교해 첫 화면 표시가 늦어지지 않았는지 확인한다.

**Vercel** — 실제 방문자가 쓰는 곳이므로 머지 전에 PR 프리뷰에서, 머지 후에 운영 주소에서 같은 항목을 확인한다.

- `/`와 기사 주소가 열리고 `__data.json` 요청이 없다. CSP와 캐시 헤더가 그대로다.
- 없는 `.xml`은 404, 없는 주소는 404 상태로 응답한 뒤 홈으로 이동, `/s/<없는 코드>`는 리다이렉트다.

**배포 환경의 CPU**

프리뷰 버전(`wrangler versions upload`)에서는 `wrangler tail`과 로그를 쓸 수 없다. 그래서 머지 전에 무료 플랜 계정에 **임시 Worker**(`ko-kaginews-cpu-test`)를 배포해 재고, 끝나면 지운다. 사용자 계정에 새 Worker를 만드는 일이므로 배포 전에 사용자에게 확인한다. 임시 Worker를 쓸 수 없으면 머지 후 자동 배포된 버전에서 잰다.

- 요청마다 다른 쿼리 문자열을 붙여 캐시를 피하고, 페이지 200건과 없는 주소 200건을 `wrangler tail`로 측정한다.
- 통과 기준: 각각 중앙값 5ms 이하, 10ms를 넘는 요청 2건(1%) 이하, 오류 1102 없음
- 기준을 넘으면 방법 B를 다시 검토한다.

## 9. 되돌리기

PR 하나를 revert하면 된다. 저장 데이터와 주소가 바뀌지 않으므로 방문자의 설정에는 영향이 없다.

## 10. 문서와 주석

- `docs/cloudflare-deployment.md`: CPU 측정표와 그 아래 설명(`/api/sse/batches`, "P4 전에 페이지를 정적 HTML로 바꿉니다"), P2의 CPU 기준 옆 "통과하지 못합니다", 문제 해결 표의 1102 대응, 첫 방문의 요청 수(약 75건)를 새 측정값에 맞게 고친다.
- `CLAUDE.md`: "static/SSR app"과 CSP 항목의 "SSR pages"를 고치고, 페이지가 서버에서 렌더링되지 않는다는 점과 `#boot-splash`를 적는다.
- 코드 주석: `cachePolicy.ts`와 `csp.js`의 "SSR page", `+layout.svelte`의 메타 태그 주석(`page.data (SSR)`, `+page.server.ts`), `language.svelte.ts`의 "from server", "server-provided"
