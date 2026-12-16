# Codex 인계: 저장소 연결 · 배포 · 검증

대상 저장소: 로컬 `C:\coupang-review-assistant` (블로그 저장소 `AI_Assistant_Repo`와 무관, 건드리지 말 것).
태그 `v0-static-validated` = 정적 앱 검증 버전(롤백 기준).

## 먼저 확인할 것 (Codex가 직접 가능한지)
1. GitHub 저장소 생성/푸시/Pages 설정 권한이 있는지. 없으면 소유자에게 "저장소 생성 + Pages(/docs) 켜기" 두 가지만 요청.
2. 이 PC에서 `gh`는 없음(2026-12-16 확인). 브라우저 로그인된 세션을 쓸 수 있으면 그 방식 사용.

## 할 일 (순서)
1. 공개 저장소 `coupang-review-assistant` 생성 → `git remote add origin … && git push -u origin main --tags`.
   - 푸시 전 `git ls-files` 에 `node_modules`, `.env`, `data/` 가 없는지 재확인(현재 없음).
2. Settings → Pages → Branch `main`, Folder `/docs`. 주소 확인: `https://<계정>.github.io/coupang-review-assistant/`.
3. 테스트(로컬 1회, Actions는 만들지 않아도 됨. 만들면 push 시에만, 블로그의 월 $15 Actions 예산 보호):
   `python -m unittest discover -s tests` · `node docs/logic.test.js` · `cd worker && npm i && node test.js`
4. Cloudflare Worker 배포(`worker/`):
   - 계정 로그인(소유자 브라우저 승인 1회 필요): `npx wrangler login`
   - `npx wrangler kv namespace create STATE` → 출력 id를 `wrangler.toml` 의 `REPLACE_WITH_KV_ID` 에 기입
   - `wrangler.toml` 의 `ALLOWED_ORIGIN` 이 실제 Pages 출처(스킴+호스트)와 같은지 확인
   - `npx wrangler secret put APP_TOKEN` (무작위 32자 이상, 예: `openssl rand -hex 24`. 값은 소유자에게 한 번만 전달)
   - `npx wrangler secret put ANTHROPIC_API_KEY` (소유자가 만든 별도 워크스페이스 키)
   - `npx wrangler deploy`
5. 실제 검증(비용 수 센트):
   - `GET /usage` → 200 확인, 잘못된 암호 → 401, 다른 Origin → 403
   - `/draft` 1회, `/extract` 1회(예시 캡처). **응답이 400이면** `output_config.effort` 거부 여부 확인 → `EFFORT` 를 빈 값으로 바꿔 재시도.
   - 모델 ID(`claude-sonnet-5-5`, `claude-haiku-5-5`)와 가격 확인 후 `src/index.js` PRICES·`notes/ARCHITECTURE_COSTS.md` 갱신
6. Pages 화면에서 [백업·설정] 에 Worker 주소와 암호 입력 → 캡처 → 후기 생성 → 복사 흐름 검증(데스크톱 브라우저 가능, 아이폰 최종 확인은 소유자).
7. 결과를 이 파일 아래에 기록하고 소유자에게 보고(민감값·토큰 출력 금지).

## 소유자만 할 수 있는 것
- Cloudflare 계정 가입/로그인 승인(새 인증), Anthropic Console 키 발급 + 워크스페이스 월 지출 한도 설정(유료 결정), 아이폰 최종 확인.

## 금지/주의
- 블로그 저장소·Worker·큐·인증정보·예약 작업·AI 사용 한도에 접근하거나 변경 금지. 같은 Cloudflare/GCP 프로젝트나 같은 Anthropic 워크스페이스를 재사용하지 말 것.
- 쿠팡 사이트 자동 접속·입력·등록 코드 추가 금지(`notes/POLICY.md`).
- Worker 오류 로그에 요청 본문(후기·캡처)을 남기지 말 것.
