# 페이지 서버 렌더링 제거 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 서버가 페이지를 렌더링하지 않고 작은 HTML만 보내게 해서, Cloudflare 무료 플랜의 CPU 한도(요청당 10ms) 안에 들어오게 한다. 방문자에게 보이는 화면은 바꾸지 않는다.

**Architecture:** 루트 `+layout.ts`에 `ssr = false`를 두고 한국어 문구는 JS 번들에 넣는다. 앱이 뜨기 전에는 `app.html`에 넣은 정적 로딩 화면이 보이고, 앱이 마운트되면 회전 각도를 이어받은 `SplashScreen`으로 바뀐다. 서버에서 꼭 처리해야 하는 단축 링크와 없는 `.xml`, `.json` 주소만 서버에 남긴다.

**Tech Stack:** SvelteKit 2.49, Svelte 5, Tailwind 4, Vitest(jsdom), wrangler 4.

**Spec:** `docs/superpowers/specs/2026-12-29-html-shell-design.md`

## Global Constraints

- Cloudflare, Vercel, node 빌드가 같은 코드를 쓴다. 플랫폼별 분기를 추가하지 않는다.
- 캐시 헤더와 CSP의 출력은 바뀌지 않는다. `cachePolicy.test.ts`, `cloudflareCache.test.ts`, `csp.test.ts`, `hooks.server*.test.ts`는 수정하지 않는다.
- `$lib/locales`(17개 언어)를 브라우저 코드에서 import하지 않는다. `$lib/locales/ko.json`만 쓴다.
- 의존성을 추가하지 않는다.
- locale 파일의 `notification.newBatch.*` 문구는 지우지 않는다.
- 변경한 파일은 `npx biome check <파일>`을 통과한다. 기존 위반은 고치지 않는다.
- 각 Task 끝에서 로컬 커밋하고, 메시지는 `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`로 끝낸다. `docs/reviews/`의 파일은 커밋하지 않는다.
- 업스트림(`kite.kagi.com`)은 요청을 몰아 보내면 429를 반환한다. CPU와 속도는 업스트림을 부르지 않는 주소로 잰다.
- 머지, 운영 배포, 임시 Worker 배포는 사용자 승인 없이 하지 않는다.

## Review Focus

1. 영어 문구를 받는 중에 한국어로 돌아오면, 늦게 도착한 영어 문구가 화면을 덮지 않는다. (Task 1)
2. 문구 요청이 실패하면 화면에 키 이름이 아니라 한국어가 남는다. (Task 1)
3. 브라우저가 `getAnimations`를 지원하지 않거나 애니메이션이 아직 시작되지 않았어도 앱이 정상으로 뜬다. (Task 3)
4. `/2026-12-28.1` 같은 배치 주소와 `/a/b.xml` 같은 하위 경로는 새 404 라우트에 걸리지 않는다. (Task 4)
5. 리다이렉트의 `Location`이 상대 주소든 절대 주소든 스모크 테스트가 같은 결과를 낸다. (Task 5)

---

## File Structure

| 파일 | 책임 |
|---|---|
| `src/lib/stores/language.svelte.ts` (수정) | 한국어 문구는 요청 없이, 다른 언어는 한 번만 요청 |
| `src/lib/services/batchNotificationService.ts` (삭제), `src/lib/hooks/usePageSetup.svelte.ts` (수정) | 동작하지 않는 알림 연결 제거 |
| `src/app.html` (수정) | 정적 로딩 화면 `#boot-splash` |
| `src/lib/client/bootSplash.ts` (신규) | 회전 각도 이어받기, 로딩 화면 제거 |
| `src/lib/components/SplashScreen.svelte`, `src/routes/+layout.svelte` (수정) | 위 함수 호출 |
| `src/routes/+layout.ts` (신규), `src/routes/+layout.server.ts` (삭제) | `ssr = false`, 한국어 문구 |
| `src/params/dataFile.ts`, `src/routes/[file=dataFile]/+server.ts` (신규) | 없는 `.xml`, `.json`의 404 |
| `src/routes/s/[code]/+page.server.ts` (수정) | `ssr = true` |
| `scripts/smoke-cloudflare.mjs` (수정) | 껍데기 HTML, 404, 단축 링크 검사 |
| `docs/cloudflare-deployment.md`, `CLAUDE.md`, 주석 (수정) | 문서 |

---

### Task 1: 한국어 문구를 다시 요청하지 않는다

**Files:**
- Modify: `src/lib/stores/language.svelte.ts` (`loadLocaleData`, `initStrings`)
- Test: `src/lib/stores/language.svelte.test.ts` (신규)

**Interfaces:**
- Produces: `language.initStrings(koreanStrings: Record<string, LocaleEntry>): void` (시그니처 불변)

- [ ] **Step 1: 실패하는 테스트 작성**

스토어는 정적으로 import한다. `vi.resetModules()`는 Svelte 런타임까지 다시 불러와 `$effect`가 실패할 수 있으므로 쓰지 않는다. 테스트마다 `localStorage.getItem`이 정해 둔 언어를 돌려주게 하고 `language.init()`을 부른 뒤, `$effect.root(() => language.initStrings(ko))`로 시작해 `flushSync()`로 반영한다. `afterEach`에서 root를 정리한다. `$lib/client/sync-manager`는 mock한다. `fetch`는 `/api/locale/<lang>`마다 직접 resolve할 수 있는 mock으로 바꾼다.

```ts
const ko = { 'app.beta': { text: '베타', translationContext: '' } };
const en = { 'app.beta': { text: 'BETA', translationContext: '' } };

it.each(['ko', 'default'])('uses the given strings without a request for %s', …)
  // localStorage 'kiteLanguage' = 값
  expect(fetch).not.toHaveBeenCalled();
  expect(language.currentStrings).toEqual(ko);
  expect(language.currentLocale).toBe('ko');
it('requests another language exactly once', …)          // 'en' 저장 → 응답 후에도 호출 1회, currentStrings는 en
it('goes back to Korean without a request', …)            // en 응답 완료 → set('ko') → ko 문구, 호출은 여전히 1회
it('ignores a response for a language that is no longer selected', …)
  // en 응답 전에 set('ko') → 그 뒤 en 응답 도착 → currentStrings는 ko, currentLocale은 'ko'
it('keeps the Korean strings when the request fails', …)  // 500 응답, 그리고 reject 각각
```

- [ ] **Step 2: 실패 확인**

Run: `npx vitest run --config vitest.config.unit.ts src/lib/stores/language.svelte.test.ts`
Expected: `ko`(요청 1회 이상), "exactly once"(2회), "goes back"(추가 요청), "ignores a response"가 FAIL

- [ ] **Step 3: 구현**

- `initStrings`: 한국어 문구와 `currentLocale = 'ko'`를 바로 넣는다. 앞쪽의 직접 `loadLocaleData` 호출은 지운다.
- `$effect`는 `languageState.current`만 추적한다. `ko`와 `default`면 한국어 문구를 넣고 끝낸다. 그 밖의 언어는 `untrack`으로 읽은 `currentLocale`과 다를 때 요청한다. (추적하면 응답의 `locale`이 요청한 값과 다를 때 다시 요청한다.)
- `loadLocaleData`: 응답을 넣기 직전에 `languageState.current !== lang`이면 버린다.
- "from server", "server-provided" 주석을 고친다.

- [ ] **Step 4: 통과 확인** — Step 2 명령, Expected: PASS
- [ ] **Step 5: 커밋** — `perf: stop refetching the bundled Korean UI strings`

---

### Task 2: 동작하지 않는 새 배치 알림 연결을 지운다

**Files:**
- Delete: `src/lib/services/batchNotificationService.ts`
- Modify: `src/lib/hooks/usePageSetup.svelte.ts` (구독, 해제, 이 코드만 쓰던 import와 `PageSetupOptions.s`)
- Modify: `usePageSetup`을 부르는 `src/routes/+page.svelte` (`s`를 더 넘기지 않음)

- [ ] **Step 1: 지울 대상 확인**

Run: `grep -rnE "batchNotification|api/sse" src`
Expected: 위 두 파일에서만 나온다.

- [ ] **Step 2: 삭제** — `toastStore`, `timeTravel`, `timeTravelBatch` import는 파일에서 더 쓰지 않으면 함께 지운다. `dataReloadService`는 남는다.

- [ ] **Step 3: 확인**

Run: `grep -rnE "batchNotification|api/sse" src; npm run check`
Expected: grep 결과 없음, 타입 오류 0개

- [ ] **Step 4: 커밋** — `fix: drop the batch notification stream this site never had`

---

### Task 3: 앱이 뜨기 전의 로딩 화면

**Files:**
- Modify: `src/app.html`, `src/lib/components/SplashScreen.svelte`, `src/routes/+layout.svelte`
- Create: `src/lib/client/bootSplash.ts`
- Test: `src/lib/client/bootSplash.test.ts`, `src/lib/components/SplashScreen.test.ts`, `src/routes/layout.splash.test.ts` (모두 신규)

**Interfaces:**
- Produces: `continueBootSplash(root: HTMLElement): void`, `removeBootSplash(): void`

- [ ] **Step 1: 실패하는 테스트 작성**

`bootSplash.test.ts` — jsdom에는 `getAnimations`가 없으므로 요소에 `getAnimations = () => [{ animationName, startTime }]`를 직접 붙인다.

```ts
it('continues each rotation from the boot splash', …)
  // boot: spin-slow 120, spin-reverse 130 / 앱: 순서를 바꿔 둘 다 900 → 이름별로 120, 130
it('leaves the app alone while a boot animation has not started', …) // startTime null → 900 유지
it('does nothing without a boot splash or getAnimations support', …) // 예외 없음
it('removes the boot splash', …)                                    // 두 번 불러도 예외 없음

// app.html을 DOMParser로 읽는다
it('shows the same copy as the app', …)
  // '#boot-splash' 텍스트에 ko.json의 app.title, app.beta, app.motto,
  // app.disclaimerAutoGenerated, app.disclaimerVerify가 모두 있다
it.each(['spin-slow', 'spin-reverse'])('animates %s like the app', …)
  // @keyframes 블록과 `animation:` 선언을 src/styles/index.css와 비교(공백 무시)
```

`layout.splash.test.ts` — `layout.clarity.test.ts`의 mock 구성을 따른다. `document.body`에 `<div id="boot-splash">`를 넣고 Layout을 렌더링하면 사라진다.

`SplashScreen.test.ts` — `HTMLElement.prototype.getAnimations`를 요소에 따라 다른 목록을 돌려주는 stub으로 바꾸고 `#boot-splash`가 있는 상태에서 `SplashScreen`을 렌더링한다. 앱 쪽 애니메이션의 `startTime`이 로딩 화면의 값이 된다. (`onMount` 연결을 지우면 실패한다.) stub은 `afterEach`에서 지운다.

- [ ] **Step 2: 실패 확인**

Run: `npx vitest run --config vitest.config.unit.ts src/lib/client/bootSplash.test.ts src/lib/components/SplashScreen.test.ts src/routes/layout.splash.test.ts`
Expected: FAIL (모듈 없음, `#boot-splash` 없음)

- [ ] **Step 3: `bootSplash.ts` 구현**

`continueBootSplash`는 `#boot-splash`와 `root`에서 `getAnimations?.({ subtree: true })`를 읽는다. `animationName`이 같고 로딩 화면 쪽 `startTime`이 `null`이 아니면 앱 쪽 `startTime`에 넣는다.

- [ ] **Step 4: `app.html`**

`%sveltekit.head%` 앞에 `<style>`, `<body>`의 첫 자식으로 `#boot-splash`를 넣는다. 값은 `SplashScreen.svelte`가 쓰는 Tailwind 클래스의 계산 결과다. 앱의 CSS가 로드된 뒤에도 모양이 변하지 않도록 margin과 글꼴을 모두 적는다. 다크 배경은 `src/styles/index.css`의 `#1a202c`가 아니라 `src/app.css`의 `.dark`가 덮어쓴 `#18181a`다. 글자 크기 설정을 바꾼 방문자는 지금처럼 앱이 뜰 때 크기가 바뀐다.

```html
<style>
  /* Same look as SplashScreen.svelte, which takes over when the app mounts. */
  #boot-splash { position: fixed; inset: 0; z-index: 50; display: flex; align-items: center; justify-content: center; background: #fff; text-align: center; font-family: ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"; line-height: 1.5; }
  #boot-splash .spin { position: relative; width: 10rem; height: 10rem; margin: 0 auto 1rem; }
  #boot-splash .spin > * { position: absolute; inset: 0; width: 100%; height: 100%; }
  #boot-splash .body { animation: spin-slow 1.5s cubic-bezier(0.4, 0, 0.2, 1) infinite; }
  #boot-splash .circle { background: url("%sveltekit.assets%/svg/spin_circle_light.svg") center / contain no-repeat; animation: spin-reverse 1.2s cubic-bezier(0.4, 0, 0.2, 1) infinite; }
  #boot-splash h1 { display: flex; align-items: center; justify-content: center; margin: 0 0 0.5rem; font-size: 1.5rem; font-weight: 700; line-height: 2rem; color: oklch(27.8% 0.033 256.848); }
  #boot-splash h1 span + span { margin: 0.125rem 0 0; margin-inline-start: 0.5rem; padding: 0.125rem 0.5rem; border-radius: 0.5rem; background: oklch(94.5% 0.129 101.54); color: #000; font-size: 0.75rem; font-weight: 500; line-height: 1rem; }
  #boot-splash p { margin: 0; font-size: 1.25rem; line-height: 1.75rem; color: oklch(44.6% 0.03 256.802); }
  #boot-splash .note { margin-top: 1.5rem; }
  #boot-splash .note p { font-size: 0.75rem; line-height: 1rem; color: oklch(55.1% 0.027 264.364); }
  html.dark #boot-splash { background: #18181a; }
  html.dark #boot-splash h1 { color: #e2e8f0; }
  html.dark #boot-splash h1 span + span { color: #000; }
  html.dark #boot-splash p { color: oklch(70.7% 0.022 261.325); }
  html.dark #boot-splash .circle { background-image: url("%sveltekit.assets%/svg/spin_circle_dark.svg"); }
  /* spin-slow, spin-reverse: src/styles/index.css의 @keyframes를 그대로 복사 */
  @media (prefers-reduced-motion: reduce) { #boot-splash .body, #boot-splash .circle { animation: none; } }
</style>
```

본문은 `div#boot-splash > div`에 `.spin`(`<img class="body" src="%sveltekit.assets%/svg/spin_body.svg" alt="">`, `<div class="circle">`), `h1`(제목, 배지 `span` 두 개), 표어 `p`, `.note`(안내 `p` 두 개) 순서로 둔다. `<script>`는 추가하지 않는다(`csp.test.ts`가 한 개로 고정한다).

- [ ] **Step 5: 앱 연결** — `SplashScreen`의 루트 요소를 `bind:this`로 잡아 기존 `onMount`의 첫 줄에서 `continueBootSplash`를 부른다. `+layout.svelte`는 `onMount`의 첫 줄에서 `removeBootSplash()`를 부른다. (자식의 `onMount`가 먼저 실행된다.)

- [ ] **Step 6: 통과 확인**

Run: `npx vitest run --config vitest.config.unit.ts src/lib/client src/lib/components src/routes src/lib/server/csp.test.ts`
Expected: PASS

- [ ] **Step 7: 커밋** — `feat: show a static loading screen before the app starts`

---

### Task 4: 서버 렌더링을 끈다

**Files:**
- Create: `src/routes/+layout.ts`, `src/params/dataFile.ts`, `src/routes/[file=dataFile]/+server.ts`
- Delete: `src/routes/+layout.server.ts`, `src/routes/[batchId]/+page.server.ts`, `src/routes/[batchId=batchId]/+page.server.ts`, `src/routes/[batchId=batchId]/[categoryId=categoryId]/+page.server.ts`
- Modify: `src/routes/s/[code]/+page.server.ts`, `src/routes/+layout.svelte`(메타 태그 주석)
- Test: `src/routes/shell.test.ts`, `src/params/dataFile.test.ts` (신규)

**Interfaces:**
- Produces: `+layout.ts`의 `ssr = false`, `load: LayoutLoad` → `{ locale: 'ko', strings }`; `match: ParamMatcher`; `GET: RequestHandler`

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
// shell.test.ts
it('turns server rendering off for every page', …)      // (await import('./+layout')).ssr === false
it('gives the app its Korean strings', …)               // load() → { locale: 'ko', strings: ko.json }
it('keeps short links on the server', …)                // (await import('./s/[code]/+page.server')).ssr === true
it('answers missing data files with a short 404', …)    // GET() → 404, text/plain, 본문 'Not found'
it('has no server load left that would add a __data.json request', …)
  // src/routes 아래 +layout.server.ts, +page.server.ts는 s/[code]/+page.server.ts 하나뿐
it('uses the data file route for top-level paths only', …)
  // src/routes에서 이름에 '=dataFile'이 든 폴더는 '[file=dataFile]' 하나뿐(하위 경로나 rest 매개변수 없음)

// dataFile.test.ts
it.each(['feed.xml', 'missing.json', 'a.b.xml'])('matches %s', …)
it.each(['world', '2026-12-28.1', '2026-12-28', 'xml', 'feed.xml.html', ''])('does not match %s', …)
```

- [ ] **Step 2: 실패 확인**

Run: `npx vitest run --config vitest.config.unit.ts src/routes/shell.test.ts src/params/dataFile.test.ts`
Expected: FAIL

- [ ] **Step 3: 구현** — matcher는 `/\.(xml|json)$/`. `+layout.ts`에는 `ssr = false`인 이유(본문이 비어 있어 서버 렌더링이 CPU만 쓴다, Spec 링크)와 `$lib/locales`를 쓰면 안 되는 이유를 주석으로 남긴다.

- [ ] **Step 4: 통과 확인과 전체 점검**

Run: `npm run test:unit`, `npm run check`, `npm run build:cloudflare`를 각각 실행한다. (빌드는 `.svelte-kit`을 함께 쓰므로 `check`가 끝난 뒤에 실행한다.)
Expected: 모두 통과

- [ ] **Step 5: 번들 확인**

Run: `grep -rlE "ニュース|Nachrichten" .svelte-kit/cloudflare/_app/immutable | head`
Expected: 결과 없음(다른 언어의 문구가 브라우저 번들에 없다). 같은 명령으로 `뉴스의 품격`을 찾으면 파일이 나와야 한다. 나오지 않으면 문자가 이스케이프된 것이므로 검색 방법을 바꾼다.

- [ ] **Step 6: 커밋** — `perf: stop rendering pages on the server`

---

### Task 5: 스모크 테스트가 회귀를 잡는다

**Files:**
- Modify: `scripts/smoke-cloudflare.mjs`, `scripts/smoke-cloudflare.test.ts`

**Interfaces:**
- 새 검사 이름: `shell`, `missing-data-file`, `short-link`. `home`은 `{ etag, body }`를 돌려준다.

- [ ] **Step 1: 실패하는 테스트 작성**

정상 응답 예시를 고친다. `HOME.body`에 `<div id="boot-splash"></div>`를 넣고, `/smoke-test-missing.xml`은 `404 text/plain`, `/s/smoke-test-missing`은 `302`와 `location: /`로 응답한다. 정해 두지 않은 주소는 지금처럼 404다.

```ts
it.each([
  ['has no loading screen', '<!doctype html>', /^shell: .*boot-splash/],
  ['was rendered on the server', `${HOME.body}<script>node_ids: [0, 2]</script>`, /^shell: .*server/],
  ['is larger than 20 KB', HOME.body + 'x'.repeat(20 * 1024), /^shell: .*bytes/],
])('fails when the home page %s', …)
it.each([
  ['serves the app shell', 200, 'text/html', /^missing-data-file: .*200/],
  ['is a 404 page', 404, 'text/html', /^missing-data-file: .*text\/html/],
])('fails when a missing data file %s', …)
it.each([
  ['renders a page', 200, undefined, /^short-link: .*200/],
  ['goes elsewhere', 302, 'https://elsewhere.test/', /^short-link: .*elsewhere/],
])('fails when a short link %s', …)
it('accepts an absolute redirect to the home page', …)   // location: https://x.test/ → 실패 없음
```

- [ ] **Step 2: 실패 확인**

Run: `npx vitest run --config vitest.config.unit.ts scripts/smoke-cloudflare.test.ts`
Expected: 새 테스트만 FAIL

- [ ] **Step 3: 구현**

- `shell`은 `home`이 받은 본문을 다시 쓴다(요청을 추가하지 않는다). 크기는 `Buffer.byteLength`로 재고 한도는 `20 * 1024`다.
- `short-link`는 상태가 300~399이고 `new URL(location, origin).href === new URL('/', origin).href`인지 본다.

- [ ] **Step 4: 통과 확인** — Step 2 명령, Expected: PASS

- [ ] **Step 5: 실제 Worker에서 확인**

1. `npm run build:cloudflare` 후 `npx wrangler dev --port 8821`을 띄우고 `npm run smoke:cloudflare -- http://127.0.0.1:8821 --local` → `Smoke test passed`
2. 스크래치 폴더의 임시 복사본에서 `ssr = false`를 지우고 빌드해 `--port 8822`로 띄운 뒤 `http://127.0.0.1:8822`를 검사 → `FAIL shell`
3. 두 서버를 PID로 멈추고 임시 복사본을 지운다.

- [ ] **Step 6: 커밋** — `test: check the HTML shell in the smoke test`

---

### Task 6: 브라우저 확인과 문서

**Files:**
- Modify: `docs/cloudflare-deployment.md`, `CLAUDE.md`, `src/lib/server/cachePolicy.ts`(주석), `src/lib/server/csp.js`(주석)

- [ ] **Step 1: 바꾸기 전후 비교** — `main`은 스크래치 폴더에 만든 임시 복사본에서 빌드해 `--port 8821`로, 이 브랜치는 `--port 8822`로 `wrangler dev`를 띄우고 Chrome으로 비교한다.

| 확인 | 기준 |
|---|---|
| JS를 막은 화면과 앱의 `SplashScreen`(라이트, 다크) | 글자, 배지, 그림의 위치와 크기가 1px 안에서 같다 |
| 로딩 화면에서 앱으로 넘어가는 순간 | 빈 화면이 없고, 두 그림의 `startTime`이 이어진다 |
| `/`, 카테고리, 기사, 지난 배치, `/about`, `/contribute`, 없는 주소, `/a/b.xml`, 영어 UI, 다크 모드 | 최종 화면과 응답 상태가 `main`과 같다. 없는 주소는 404 후 홈으로 이동 |
| 첫 방문의 요청 | `/api/sse/batches`, `/api/locale/ko`, `__data.json` 없음. Worker로 가는 요청 수(정적 파일 포함 여부를 구분)를 운영 문서의 "약 75건"과 같은 조건으로 전후에 기록 |
| 콘솔 | `main`에 없던 오류나 CSP 위반 없음 |
| 첫 화면 표시(느린 모바일, 빠른 인터넷, 각 3회 이상 번갈아) | 중앙값이 `main`보다 늦지 않다 |

- [ ] **Step 2: node 빌드 확인** — `npm run build` 후 `PORT=8823 npm start`로 Step 1의 화면 목록, 첫 방문 요청, 콘솔을 같은 기준으로 확인한다. 없는 `.xml`(404)과 `/s/<없는 코드>`(리다이렉트)도 본다. 끝나면 띄운 서버를 모두 PID로 멈추고 임시 복사본을 지운다.
- [ ] **Step 3: 문서와 주석** — Spec §10의 목록대로 고친다. 운영 문서의 "현재 상태"도 고친다. 자동 배포는 이미 켜져 있다(실행 기록은 `gh run list --workflow deploy-cloudflare.yml`). CPU 수치는 Task 7에서 채우므로, 그 전까지 옛 수치를 새 수치처럼 적지 않는다.
- [ ] **Step 4: 커밋** — `docs: describe the static HTML shell`

---

### Task 7: PR과 배포 환경 확인

- [ ] **Step 1: 개발 리뷰 루프**(dev-review-loop) — 두 번 연속 지적 사항이 없을 때까지
- [ ] **Step 2: 푸시하고 PR을 연다.** CI가 모두 통과해야 한다.
- [ ] **Step 3: PR의 Vercel 프리뷰 확인** — Spec §8 "Vercel" 목록
- [ ] **Step 4: 배포 환경의 CPU**
  1. `npx wrangler whoami`의 계정이 지금 배포본(`ko-kaginews.laeyoung.workers.dev`)이 있는 무료 플랜 계정과 같은지 확인한다. `whoami`는 요금제를 보여 주지 않으므로 승인을 요청할 때 계정을 함께 밝힌다. 임시 Worker `ko-kaginews-cpu-test`의 배포와 삭제를 사용자에게 확인받는다.
  2. 브랜치의 최신 커밋에서 `npm run build:cloudflare`를 다시 실행한다. (Task 6의 node 빌드가 `.svelte-kit/output`을 덮어썼다.)
  3. `npx wrangler deploy --name ko-kaginews-cpu-test`
  4. `npx wrangler tail ko-kaginews-cpu-test --format json`을 켠 채, 서로 다른 쿼리 문자열을 붙인 페이지 200건과 없는 주소 200건을 보낸다. 이름을 빼면 기존 배포본을 재게 된다.
  5. 측정이 실패해도 `npx wrangler delete --name ko-kaginews-cpu-test`로 지우고, 주소가 응답하지 않는지 확인한다.
  - 통과 기준: 각각 중앙값 5ms 이하, 10ms를 넘는 요청 2건 이하, 오류 1102 없음
  - **기준을 넘으면** 머지를 묻지 않는다. 결과를 사용자에게 알리고 Spec의 방법 B를 다시 검토한다.
  - **승인받지 못하거나 임시 Worker를 쓸 수 없으면** 머지 후 자동 배포된 버전에서 같은 방법과 기준으로 잰다. 머지를 물을 때 CPU를 아직 재지 못했다고 밝힌다. 잰 수치는 후속 PR로 운영 문서에 적는다. 기준을 넘으면 사용자에게 알리고, revert(Spec §9)할지 묻고, 방법 B를 다시 검토한다.
- [ ] **Step 5: 머지 전에 쟀으면 새 수치를 운영 문서에 반영하고 푸시한다.**
- [ ] **Step 6: 머지 여부를 사용자에게 묻는다.** 머지되면 Vercel 운영 주소에서 Step 3의 항목을 다시 확인한다. Cloudflare는 `deploy-cloudflare.yml` 실행이 성공했는지 본 뒤 확인한다. 실행이 건너뛰어졌으면 자동 배포가 꺼진 것이므로 사용자에게 알린다.
