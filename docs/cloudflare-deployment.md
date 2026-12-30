# Cloudflare 배포 운영 문서

Vercel에서 Cloudflare Workers로 옮기고 운영하는 절차입니다. 설계 이유는 [설계 문서](superpowers/specs/2026-12-29-cloudflare-migration-design.md)에 있습니다.

**현재 상태 (2026-12-30):** 운영 주소는 <https://ko-kaginews.laeyoung.workers.dev>입니다. 옛 주소 `ko-kaginews.vercel.app`으로 온 방문자는 이 주소로 보냅니다(P4). 자동 배포가 켜져 있으며(`CLOUDFLARE_DEPLOY_ENABLED=true`), 실행 기록은 `gh run list --workflow deploy-cloudflare.yml -R Laeyoung/Ko-KagiNews`로 봅니다.

**일정:** P4의 24시간 뒤와 7일 뒤 확인을 통과하면 2027-01-06 이후 Vercel에는 리다이렉트만 남깁니다(P5).

문서의 명령에서 `<SITE_URL>`은 배포된 주소입니다(예: `https://ko-kaginews.<서브도메인>.workers.dev`).

## 1. 구성

| 항목 | Vercel | Cloudflare |
|---|---|---|
| 실행 환경 | Vercel Functions | Workers (`wrangler.jsonc`) |
| 빌드 | `VERCEL=1 npm run build` | `npm run build:cloudflare` |
| 정적 파일 헤더 | `vercel.json` | `_headers` |
| 엣지 캐시 | Vercel CDN | Workers Cache |
| 배포 | GitHub 앱이 `main` 푸시를 감지 | `.github/workflows/deploy-cloudflare.yml` |

두 플랫폼은 같은 캐시 정책(`src/lib/server/cachePolicy.ts`)을 쓰고, 헤더 형식만 다릅니다. 배포할 때마다 빈 캐시로 시작하는 점도 같습니다.

**캐시 동작 확인하기**

```bash
curl -s -o /dev/null -D - <SITE_URL>/ | grep -iE 'cache|etag'
```

- `cf-cache-status`가 `HIT`나 `UPDATING`이면 Worker를 실행하지 않고 응답한 것입니다. 배포 직후에는 `MISS`나 `BYPASS`가 먼저 나올 수 있습니다.
- `Cloudflare-CDN-Cache-Control`은 Cloudflare가 제거하므로 배포된 주소에서는 보이지 않습니다. 값을 보려면 `npm run build:cloudflare` 후 `npm run preview:cloudflare`로 로컬에서 확인합니다.
- `curl -I`는 쓰지 않습니다. `HEAD` 요청은 캐시 대상이 아니라서 다른 결과가 나옵니다.

**무료 플랜 한도**

| 한도 | 값 | 넘으면 |
|---|---|---|
| 요청 수 | 계정 전체 하루 100,000건, 09:00 KST에 초기화 | 오류 1027 |
| CPU 시간 | 요청당 10ms | 오류 1102 |

Workers Cache를 켜면 캐시에서 나간 응답과 정적 파일도 요청 수에 들어갑니다.

> [!WARNING]
> **첫 방문에 약 65건, 기사를 하나 열 때마다 약 70~100건의 요청이 나갑니다.** 방문자가 기사를 3개씩 연다면 하루 약 300명에서 무료 한도에 닿습니다.
>
> 2026-12-30에 `wrangler dev`와 빈 프로필의 Chrome(1280×900)으로 측정한 값입니다(기사를 열 때의 값은 2026-12-29). 기사를 열 때 나가는 요청은 대부분 출처 아이콘입니다. 출처마다 두 화질을 받기 때문입니다(`src/lib/services/faviconService.ts`). 아이콘과 이미지는 브라우저가 하루 동안 보관하므로 같은 날 다시 방문하면 줄어듭니다.

전환하기 전에 [P4의 사전 확인](#p4-방문자-옮기기)에서 실제 요청 수를 확인합니다.

> [!NOTE]
> **캐시되지 않은 페이지의 CPU 시간은 중앙값 2ms이고, 약 1%가 한도 10ms를 넘습니다.** 페이지를 서버에서 렌더링하던 2026-12-29 배포본은 대부분 한도를 넘었습니다. 두 버전 모두 무료 플랜 계정에 배포해 `wrangler tail`로 측정했습니다.
>
> | 요청 | 측정 수 | 중앙값 | 최대 | 10ms 초과 |
> |---|---|---|---|---|
> | 페이지 (2026-12-30, 지금 방식) | 378 | 2ms | 18ms | 4 |
> | 없는 주소의 404 (2026-12-30, 지금 방식) | 375 | 1ms | 22ms | 3 |
> | 페이지 (2026-12-29, 서버 렌더링) | 56 | 24ms | 135ms | 53 |
> | `/api/favicon-proxy` | 191 | 2ms | 12ms | 1 |
> | `/api/image-proxy` | 22 | 3ms | 9ms | 0 |
>
> 오류 1102는 한 번도 없었습니다. Cloudflare는 가끔 넘는 것은 허용하지만 [계속 넘으면 실행을 중단](https://developers.cloudflare.com/workers/platform/limits/#cpu-time)합니다. 그래서 페이지를 서버에서 렌더링하지 않고, 로딩 화면만 든 작은 HTML을 보냅니다(`src/routes/+layout.ts`의 `ssr = false`). 2026-12-30 값은 임시 Worker에 페이지와 없는 주소를 200건씩 두 번 보내 로그에 남은 753건을 집계한 것입니다.

## 2. 최초 설정

1. [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) 화면을 한 번 엽니다. `workers.dev` 서브도메인이 이때 만들어지며, 없으면 첫 배포가 실패합니다. 계정 ID도 여기에서 확인합니다.
2. [Account API tokens](https://dash.cloudflare.com/?to=/:account/api-tokens)에서 토큰을 만듭니다. 권한은 **Edit Cloudflare Workers**, 범위는 이 Worker를 둘 계정 하나로 제한합니다. 커스텀 도메인을 쓸 때만 해당 도메인(zone)을 추가합니다.
3. GitHub 저장소에 시크릿과 변수를 등록합니다. 시크릿 값은 명령을 실행한 뒤 나오는 프롬프트에 붙여 넣습니다.

```bash
gh secret set CLOUDFLARE_API_TOKEN -R Laeyoung/Ko-KagiNews
gh secret set CLOUDFLARE_ACCOUNT_ID -R Laeyoung/Ko-KagiNews
```

| 저장소 변수 | 값 | 필수 |
|---|---|---|
| `CLOUDFLARE_DEPLOY_ENABLED` | `true`면 배포합니다. 다른 값이거나 없으면 배포하지 않습니다. | 예 |
| `CLOUDFLARE_SITE_URL` | 배포 후 스모크 테스트를 실행할 주소. 없으면 경고를 남기고 건너뜁니다. | 권장 |
| `VITE_CLARITY_ENABLED` | Vercel 운영 환경과 같은 값. `true`일 때만 Clarity를 불러옵니다. | 아니요 |
| `VITE_CLARITY_PROJECT_ID` | 없으면 `src/lib/client/clarity.ts`의 기본값을 씁니다. | 아니요 |
| `TRANSLATIONS_ENABLED` | `false`면 한국어 번역을 끕니다. 기본값은 `true`입니다. | 아니요 |

변수는 `gh variable set <이름> --body <값> -R Laeyoung/Ko-KagiNews`로 등록합니다. 변수를 바꾼 뒤에는 다시 배포해야 적용됩니다.

## 3. 배포

**자동 배포** — 변수가 켜져 있으면 다음 두 경우에 `main`의 최신 커밋을 배포합니다.

- `main`에 푸시할 때
- 번역 크론(`translate.yml`)이 sidecar를 커밋한 뒤. `GITHUB_TOKEN`으로 푸시하면 다른 워크플로가 실행되지 않으므로 번역 워크플로가 배포를 직접 호출합니다.

**수동 배포**

```bash
gh workflow run deploy-cloudflare.yml --ref main -R Laeyoung/Ko-KagiNews
```

GitHub Actions를 쓸 수 없을 때만 로컬에서 배포합니다. 배포는 로그인된 계정으로 올라가므로 `whoami`에 나온 계정이 맞는지 먼저 확인합니다.

```bash
npx wrangler login
npx wrangler whoami
npm run build:cloudflare
npm run deploy:cloudflare
```

`wrangler login`은 기존 로그인을 덮어씁니다. Cloudflare 계정을 여러 개 쓴다면 이름을 붙여 따로 저장합니다(베타 기능).

```bash
npx wrangler auth create <프로필 이름>
npm run deploy:cloudflare -- --profile <프로필 이름>
```

로컬 배포에는 저장소 변수가 적용되지 않습니다. 해당하는 값이 있으면 직접 넣습니다.

- Clarity를 쓰는 경우: `VITE_CLARITY_ENABLED=true npm run build:cloudflare`
- 번역을 꺼 둔 경우: 빌드와 배포에 모두 넣어야 합니다. 하나라도 빠지면 번역이 다시 나옵니다.

  ```bash
  TRANSLATIONS_ENABLED=false npm run build:cloudflare
  npm run deploy:cloudflare -- --var TRANSLATIONS_ENABLED:false
  ```

**결과 확인**

```bash
npm run smoke:cloudflare -- <SITE_URL>
```

`Smoke test passed`가 나오면 성공입니다. 실패하면 `FAIL <검사 이름>: <원인>`을 출력하고 종료 코드 1로 끝납니다. 배포 워크플로도 마지막 단계에서 같은 테스트를 실행합니다. **스모크 테스트가 실패해도 새 버전은 이미 배포된 상태**이므로, 문제가 있으면 [롤백](#5-롤백)합니다.

## 4. 전환

### P2. Cloudflare에 배포하고 검증

[최초 설정](#2-최초-설정)을 마친 뒤 실행합니다. 방문자는 계속 Vercel을 쓰므로 서비스에 영향이 없습니다.

```bash
gh variable set CLOUDFLARE_DEPLOY_ENABLED --body true -R Laeyoung/Ko-KagiNews
gh workflow run deploy-cloudflare.yml --ref main -R Laeyoung/Ko-KagiNews
```

배포가 끝나면 로그의 Deploy 단계에 나온 주소를 등록합니다. 다음 배포부터 스모크 테스트가 자동으로 실행됩니다.

```bash
gh variable set CLOUDFLARE_SITE_URL --body <SITE_URL> -R Laeyoung/Ko-KagiNews
```

통과 기준:

- [ ] 원격 스모크 테스트를 1시간 간격으로 5회 실행해 모두 통과합니다.
  ```bash
  for i in 1 2 3 4 5; do npm run smoke:cloudflare -- <SITE_URL>; [ $i -lt 5 ] && sleep 3600; done
  ```
- [ ] 위 요청에 429, 오류 1102, 5xx가 없습니다.
- [ ] 번역 크론이 만든 커밋이 자동으로 한 번 이상 배포됩니다.
- [ ] Workers 대시보드 → `ko-kaginews` → Metrics에서 CPU 시간 P99가 10ms(무료 플랜)보다 낮고 "Exceeded CPU Limit"이 0건입니다. 페이지를 서버에서 렌더링하던 2026-12-29 배포본은 이 기준을 통과하지 못했습니다([측정값](#1-구성)).

되돌리기: `gh variable set CLOUDFLARE_DEPLOY_ENABLED --body false -R Laeyoung/Ko-KagiNews`

### P3. 최종 도메인 결정

`workers.dev` 주소를 그대로 쓰거나 [커스텀 도메인](#6-커스텀-도메인)을 연결합니다. 2026-12-30에 `ko-kaginews.laeyoung.workers.dev`로 정했습니다.

> [!IMPORTANT]
> 주소가 바뀌면 방문자의 설정과 읽음 기록(`localStorage`)이 이어지지 않습니다. 이번 이전에서 한 번은 피할 수 없습니다. 나중에 도메인을 또 바꾸면 한 번 더 사라지므로 **P4 전에 최종 주소를 확정합니다.**

되돌리기: `routes`를 지우고 배포해도 **도메인은 연결된 채로 남습니다.** 다음 순서로 해제합니다.

1. `wrangler.jsonc`에서 `routes`를 제거하고 배포합니다. 순서를 바꾸면 다음 배포가 도메인을 다시 연결합니다.
2. 대시보드에서 Worker → **Settings** → **Domains & Routes**를 열고 도메인을 삭제합니다.
3. `CLOUDFLARE_SITE_URL`을 `workers.dev` 주소로 되돌립니다.

### P4. 방문자 옮기기

**사전 확인** — Vercel 대시보드의 Usage에서 이 프로젝트의 하루 **CDN Requests**(예전 이름은 Edge Requests)를 확인합니다. 2026-12-22~29에는 하루 평균 약 4,000건, 최대 6,258건이었습니다.

- 70,000건 미만: 무료 플랜으로 진행합니다.
- 70,000건 이상: Workers Paid(월 $5)로 올리거나 출처 아이콘을 한 화질만 받도록 줄인 뒤 진행합니다.

**1. 리다이렉트 추가** — `vercel.json`을 아래 내용으로 바꿉니다. 나중에 도메인을 바꾸면 `destination`도 새 도메인으로 고칩니다. `has` 조건 때문에 PR 프리뷰 주소에는 적용되지 않습니다. `permanent: false`는 307이므로 브라우저가 영구히 기억하지 않습니다.

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "git": {
    "deploymentEnabled": {
      "gh-pages": false
    }
  },
  "redirects": [
    {
      "source": "/(.*)",
      "has": [{ "type": "host", "value": "ko-kaginews.vercel.app" }],
      "destination": "https://ko-kaginews.laeyoung.workers.dev/$1",
      "permanent": false
    }
  ],
  "headers": [
    {
      "source": "/news/manifest.json",
      "headers": [
        {
          "key": "Cache-Control",
          "value": "public, max-age=0, must-revalidate"
        }
      ]
    },
    {
      "source": "/news/:hash([a-f0-9]{64}).json",
      "headers": [
        {
          "key": "Cache-Control",
          "value": "public, max-age=31536000, immutable"
        }
      ]
    }
  ]
}
```

옛 주소를 이미 열어 둔 탭은 새로고침하면 새 주소로 이동합니다. 그 전에는 기사를 불러오지 못할 수 있습니다.

`source`를 `/:path*`로 쓰면 홈(`/`)이 이동하지 않습니다.

**2. 확인** — 배포가 끝나면 두 주소 모두 307과 새 주소가 나와야 합니다.

```bash
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' 'https://ko-kaginews.vercel.app/'
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' 'https://ko-kaginews.vercel.app/world/latest?lang=ko'
```

**3. 주소 갱신** — `README.md`의 라이브 주소와 GitHub 저장소의 홈페이지 주소를 바꿉니다.

**4. 24시간 뒤와 7일 뒤에 다시 확인** — 실제 트래픽에서만 드러나는 문제를 봅니다. 무료 플랜의 로그는 7일만 보관됩니다.

- [ ] Metrics: CPU 초과 오류 0건, 하루 요청 수 70,000건 미만
- [ ] Workers Logs: 응답 상태가 429인 요청이 1% 미만

기준을 벗어나면 [문제 해결](#7-문제-해결)을 따르고, 서비스가 어려운 수준이면 [롤백](#5-롤백)합니다.

되돌리기: [롤백](#5-롤백)을 따릅니다. Cloudflare 안에서 이전 버전으로 되돌리는 것이 우선입니다.

### P5. Vercel 정리

P4 이후 7일 동안 기준을 지켰을 때 별도 PR로 진행합니다. 옛 주소로 들어오는 방문자를 위해 리다이렉트만 남깁니다.

1. `vercel.json`을 아래 내용으로 바꿉니다. 앱을 빌드하지 않는 설정입니다. `destination`은 P4와 같은 값입니다.

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "framework": null,
  "installCommand": "",
  "buildCommand": "mkdir -p .vercel-redirect && touch .vercel-redirect/index.html",
  "outputDirectory": ".vercel-redirect",
  "git": {
    "deploymentEnabled": {
      "gh-pages": false
    }
  },
  "redirects": [
    {
      "source": "/(.*)",
      "has": [{ "type": "host", "value": "ko-kaginews.vercel.app" }],
      "destination": "https://ko-kaginews.laeyoung.workers.dev/$1",
      "permanent": false
    }
  ]
}
```

2. `@sveltejs/adapter-vercel`과 `svelte.config.js`의 Vercel 분기를 제거하고, `scripts/deploy-target.test.ts`에서 Vercel 항목을 지웁니다.
3. PR의 Vercel 배포가 성공하는지 확인하고 병합한 뒤, P4의 `curl` 명령으로 리다이렉트를 다시 확인합니다.

이후에는 PR마다 만들어지던 Vercel 프리뷰를 쓸 수 없습니다.

되돌리기: P5 PR을 revert합니다.

## 5. 롤백

P4 이후에는 방문자의 설정이 새 주소에 쌓입니다. Vercel로 돌아가기보다 Cloudflare에서 이전 버전으로 되돌립니다.

1. 자동 배포를 멈춥니다. 번역 실행은 새 배치를 최대 140분 기다린 뒤 배포를 호출하므로 **번역 실행도 함께 취소**합니다.

   ```bash
   R=Laeyoung/Ko-KagiNews
   gh variable set CLOUDFLARE_DEPLOY_ENABLED --body false -R $R
   for w in deploy-cloudflare.yml translate.yml; do
     for s in in_progress queued pending; do
       gh run list --workflow=$w --status=$s --json databaseId --jq '.[].databaseId' -R $R \
         | xargs -I{} gh run cancel {} -R $R
     done
   done
   ```

2. 정상 버전으로 되돌리고 확인합니다.

   ```bash
   npx wrangler login
   npx wrangler deployments list
   npx wrangler rollback <version-id>
   npm run smoke:cloudflare -- <SITE_URL>
   ```

3. `main`에서 문제가 된 커밋을 revert합니다.
4. 변수를 다시 켜고 배포한 뒤 스모크 테스트를 확인합니다.

   ```bash
   gh variable set CLOUDFLARE_DEPLOY_ENABLED --body true -R Laeyoung/Ko-KagiNews
   gh workflow run deploy-cloudflare.yml --ref main -R Laeyoung/Ko-KagiNews
   ```

   1단계에서 번역 실행을 취소했다면 번역도 다시 실행합니다.

   ```bash
   gh workflow run translate.yml --ref main -R Laeyoung/Ko-KagiNews
   ```

변수를 끈 동안에는 새 번역이 배포되지 않습니다.

**Cloudflare 자체를 쓸 수 없을 때만** Vercel로 돌아갑니다. P5까지 마쳤다면 P5 PR을 먼저 revert하고, 그다음 P4의 리다이렉트 커밋을 revert합니다. 방문자는 옛 주소에 남아 있던 설정을 다시 보게 됩니다.

## 6. 커스텀 도메인

도메인의 DNS를 같은 Cloudflare 계정에서 관리해야 합니다.

1. API 토큰의 범위에 이 도메인(zone)을 추가합니다. 배포보다 먼저 해야 합니다. 권한이 없으면 도메인 연결 단계에서 배포가 실패합니다.
2. `wrangler.jsonc`에 `routes`를 추가하고 배포합니다. DNS 레코드는 자동으로 만들어집니다.

   ```jsonc
   "routes": [{ "pattern": "news.example.com", "custom_domain": true }]
   ```

3. 도메인 설정에서 **Rocket Loader**, **Email Obfuscation**, **Web Analytics 자동 삽입**을 끕니다. HTML에 스크립트를 넣는 기능이라 이 앱의 CSP가 차단합니다.
4. `CLOUDFLARE_SITE_URL`을 새 주소로 바꾸고 스모크 테스트를 실행합니다.

`workers.dev` 주소의 설정과 읽음 기록은 새 도메인으로 이어지지 않습니다.

## 7. 문제 해결

| 증상 | 원인 | 대응 |
|---|---|---|
| 오류 1102 | 요청 하나가 CPU 한도를 초과 | Metrics에서 빈도를 확인합니다. 스모크 테스트의 `shell` 검사로 페이지가 다시 서버에서 렌더링되는지 보고, Workers Logs에서 오래 걸리는 주소를 찾습니다. 해결되지 않으면 Workers Paid로 올립니다. **요금제를 올린 뒤 다시 배포해야** 새 한도가 적용됩니다. |
| 오류 1027 | 하루 요청 100,000건 초과 | 09:00 KST에 초기화됩니다. 바로 복구하려면 Workers Paid로 올립니다. |
| API 응답이 429 | 업스트림(Kagi)이 요청을 제한 | 잠시 뒤 다시 확인합니다. P2에서 계속 발생하면 전환하지 않습니다. |
| `cf-cache-status`가 계속 `BYPASS`나 `MISS` | 캐시에 저장되지 않는 응답 | 배포 직후라면 1분 뒤 다시 확인합니다. 쿠키나 `Authorization`이 있는 요청, 200이 아닌 응답, 정책이 없는 경로는 저장하지 않는 것이 정상입니다. |
| 스모크 테스트의 `adapter-cache` 또는 `home` 실패 | 캐시 헤더가 Cloudflare용으로 바뀌지 않음 | `src/lib/server/cloudflareCache.ts`와 `hooks.server.ts`를 확인합니다. |
| 스모크 테스트의 `shell` 실패 | 페이지를 서버에서 다시 렌더링하거나 HTML에 데이터가 들어감. 무료 플랜의 CPU 한도를 넘게 됨 | `src/routes/+layout.ts`의 `ssr = false`를 확인하고, 새로 생긴 서버 `load`를 찾습니다. |
| 스모크 테스트의 `missing-asset` 실패 | 없는 JS 파일의 404를 브라우저가 저장할 수 있음 | `npm run build:cloudflare`로 빌드했는지 확인하고, `scripts/uncached-missing-assets.mjs`를 확인합니다. |
| 빌드가 `adapter-cloudflare changed its worker`로 실패 | 어댑터가 업데이트됨 | 새 버전이 404에 `no-store`를 붙이면 `scripts/uncached-missing-assets.mjs`를 제거하고, 아니면 새 코드에 맞게 고칩니다. |
| `WARN news-manifest: empty` | 정적 뉴스 스냅샷이 없음 | 사이트는 API로 동작합니다. `translate.yml`의 "Generate public news snapshots" 단계를 확인합니다. |
| 뉴스가 영어로 나옴 | 번역 sidecar가 배포되지 않음 | ① `data/translations/`에 최신 배치가 커밋됐는지 확인합니다. ② 그 커밋 뒤에 배포가 실행됐는지 확인합니다. ③ `TRANSLATIONS_ENABLED`가 `false`가 아닌지 확인합니다. |
| 로그의 `sidecars bundled at build time` | 정상 | Worker에는 번역 폴더가 없어 빌드에 포함된 사본을 씁니다. |
| 배포 단계가 `CLOUDFLARE_API_TOKEN … is not set`으로 실패 | 시크릿이 없음 | [최초 설정](#2-최초-설정)의 3번을 확인합니다. |
