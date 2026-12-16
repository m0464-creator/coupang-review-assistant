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
   - (KV 불필요: 한도 계산은 Durable Object `BUDGET`, 첫 배포 때 마이그레이션 자동 적용)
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

## 검증 기록 (2026-12-16, Claude가 인계 검토 중 수행)
- 인계 코드 검토에서 결함 2건 발견·수정: ① `APP_TOKEN` 미설정 시 빈 암호 통과 → 16자 미만이면 503으로 거부 ② 한도 확인과 차감이 분리돼 동시 요청이 월 한도 초과 가능 → Durable Object에서 최악 비용 선예약→실비 정산(실패 시 환불), 중복 `requestId` 거부.
- 단위 테스트(모의 AI): 동시 50요청 한도 초과 없음, 일 호출 한도, 중복·동시 중복(409), 실패 환불, 재시도.
- 로컬 `wrangler dev`(workerd)는 이 Windows PC에서 access violation으로 재현 가능하게 종료 → 로컬 런타임 검증 불가.
- 대신 `wrangler deploy --temporary`(로그인 없는 임시 미리보기, 비밀값 없음, 시험용 암호)로 실제 Cloudflare 런타임 검증: 출처 403, 잘못된/빈 암호 401, CORS 204, 20회 실패 후 잠금 429, AI 키 없을 때 502(내부 정보 미노출) + 병렬 30건 후 비용 $0(환불 정상). 임시 주소는 만료되며 운영용이 아님.
- **아직 미검증**: 실제 Anthropic 호출(모델 ID·`output_config.effort`·가격), 캡처 인식 정확도, 후기 품질, 실제 한도 도달 시 동작, 아이폰 Safari. (소유자의 Anthropic 키가 필요)

## 실서비스 검증 기록 (2026-12-16, 운영 Worker)
- 배포: Cloudflare Workers 무료 플랜, Durable Object 동작 확인. Pages: main /docs.
- 실제 Claude 호출: 일반/체험단 초안 생성 통과(200), `effort=low` 허용됨, 모델 ID(`claude-sonnet-5-5`, `claude-haiku-5-5`) 유효.
- 캡처 인식(합성 이미지 3행): 상품명·마감일(D-n, YYYY.MM.DD) 정확. 실제 쿠팡 캡처 정확도는 미검증.
- 비용(실측): 초안 1건 약 $0.005~0.007, 캡처 1건 약 $0.0002. Worker 월 누적 표시는 사용 후 $0.0165.
- 한도: 월 한도 도달 시 429, 같은 requestId 재요청 409, 호출 실패 시 예약 환불(0원).
- 교훈: 숨김 프롬프트에 Ctrl+V로 붙여넣으면 제어문자가 저장됨 → `(Get-Clipboard -Raw).Trim() | npx.cmd wrangler secret put ...`.
- 알려진 한계: 초안이 입력보다 한 단계 풀어쓰는 경향(예: "가벼움"→"한 손으로"), 체험단 초안 끝에 "제공받아" 문구가 들어가 앱의 대가성 문구와 중복될 수 있음. 사용자가 복사 전 확인.
- Python urllib 기본 User-Agent는 Cloudflare 1010으로 차단됨(브라우저는 영향 없음).

## 후기 프롬프트 개편 (2026-12-16)
- STYLE을 정보형 상품평으로 재작성: 정보량별 구성 A/B/C(한줄평·실제 사용 후기·장점·단점·총평), 이모지는 소제목 표시에만, 상품명 기준 규격과 개인 경험 구분, 카테고리별 구매자 관심사는 사용자 입력과 연결될 때만 사용.
- 최근 후기 3건의 소제목·첫 문장을 피하도록 전달(양식 반복 방지). 질문은 `[[질문]]` 블록으로 최대 2개, 앱에 선택 안내로만 표시.
- 코드 검사(UNVERIFIED): "못 써 봤다/아직 못 했다/평소 쓰던" 같은 입력에 없는 단정은 1회 재작성, 남으면 경고.
- 다른 사람 후기 본문은 수집·인용하지 않음(약관·저작권·독창성 문제). 외부 스펙 조회도 하지 않음.

## 터치 평가·일괄 생성 구조 (2026-12-17)
**역할:** Claude=설계·구현·품질(이 변경), Codex=아래 테스트·배포 점검 담당. 블로그 시스템·자격증명·큐는 건드리지 않는다.

**흐름:** 가져오기 → [평가] 탭에서 별점 + 상품 종류별 항목 👍/👎(+사용 기간) 터치 또는 음성 → [후기 만들기](일괄, 최대 10건/회) → 목록의 [다음 후기 복사] → 쿠팡에 직접 붙여넣고 등록.
- 자유 텍스트는 필수 아님. 경험 = 메모/기존 입력 **또는** 터치한 항목. 별점만 있으면 경험이 아니므로 **보류**(AI 호출 안 함).
- 기존 메모·좋았던/아쉬운 점이 있으면 항목 질문을 다시 하지 않고 별점만 받는다(재사용).
- 단계(`CRA.stage`): hold → rate → ready → review|drafted|copied → done. 입력(별점·항목·메모)이 바뀌면 sig 불일치로 ready로 돌아가 재생성 대상.
- Worker 신규: `POST /options`(상품명→항목명 6~8개, Haiku, 상품 주장 없음), `POST /voice`(받아쓴 글→상품별 별점·항목·메모, 말하지 않은 건 비움, 항목명은 제시된 목록에서만). `/draft`는 `picks[{label,v:+|-}]`, `rating(1~5)`, `period`를 받고 값은 서버에서 정제.
- 상품 정보는 상품명에 적힌 것만(“상품명 기준으로 …”). 쿠팡 페이지 접근/타인 후기 수집 없음. 항목명이 가리키는 측면 외의 정도·원인·수치·장면, 재구매 의사, 구매 이유, “경험 없다/말씀드리지 않겠다” 류는 프롬프트 금지 + 코드 가드(UNVERIFIED, 1회 재작성 후 경고).
- **체험단 최소 글자수 통일:** 이전엔 프롬프트 본문 180자 vs 앱 검사(대가성 문구 포함) 200자로 어긋났음. 지금은 **본문 200자(대가성 문구 제외)**를 프롬프트·Worker·앱이 같은 기준으로 쓴다. 분량 부족은 재작성으로 채우지 않고 `review`(보강 필요, 항목을 더 고르기)로 표시. 700자 초과는 경고. 실측: 항목 1개 체험단은 일반정보로 겨우 200자(권장 3개 이상).

**Codex 점검 요청(미실시):** ① iPhone Safari에서 터치 평가·별점·📋 다음 후기 복사(클립보드)·음성(webkitSpeechRecognition 미지원 시 키보드 받아쓰기) 실기 확인 ② 10건 일괄 생성 시 소요시간·비용(건당 ≈$0.01)·중간 실패 처리 ③ `/voice` 상품 매칭 정확도(비슷한 상품명 다수일 때) ④ 카테고리 다양(식품·의류·가전·유아) 후기 품질 샘플 ⑤ 배포 후 `/usage`·한도 동작 재확인. 코드 테스트: `node docs/logic.test.js`, `cd worker && node test.js`.

**실측(운영 Worker, 실제 Claude):** /options≈$0.00013, /voice≈$0.0001, /draft≈$0.007–0.016(재작성 시 2배). 선풍기·물티슈·생수·낮은 별점(2점) 케이스에서 오류 없음. 한계: 항목 👍만 있을 때 “소음이 거슬리지 않았다”처럼 한 단계 풀어 쓰는 표현이 가끔 생김.
