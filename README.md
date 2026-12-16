# coupang-review-assistant

쿠팡 구매후기 작성 지원 · 체험단 기한 관리. **희일기 블로그 시스템(`AI_Assistant_Repo`)과 완전히 독립**입니다.
파이썬 표준 라이브러리만 사용합니다.

## 격리 원칙
- 코드·DB(`data/cra.sqlite`)·봇·Chrome 프로필 모두 별도. 블로그 저장소/큐/Drive/예약 작업은 읽지도 쓰지도 않습니다.
- 유일한 접점: 블로그 잠금 파일 존재 여부를 **읽기 전용**으로 확인(`python -m cra guard`, 종료코드 75 = 블로그 실행 중).
  브라우저 작업은 이 가드가 `BLOG_IDLE`일 때만 시작합니다.
- 쿠팡 로그인 정보 저장 없음. 제출은 **항상 사용자가 직접** 합니다.

## 사용 (PowerShell)
```powershell
cd C:\coupang-review-assistant
python -m cra serve            # http://127.0.0.1:8765  (폰/PC 브라우저 화면)
python -m cra list             # 마감 임박 순
python -m cra need-draft       # 메모가 있어 초안이 필요한 항목(JSON) -> Claude가 작성
python -m cra set-draft 3 draft.txt
python -m cra guard
python -m unittest discover -s tests
```

## 흐름
1. 화면에서 미작성 목록 붙여넣기(상품명 + 마감일) → 마감 임박 순, D-3 이내 강조, 중복 자동 제외
2. 상품마다 **실제 사용 경험 메모** 입력(없으면 초안 작성 불가)
3. Claude가 메모만 근거로 초안 작성(블로그 말투 기반, `notes/DRAFT_STYLE.md`) → 수정 → 승인
4. [문구 복사] → 쿠팡에 붙여넣고 **직접 제출** → [제출 완료]
5. 체험단은 선정일/수령일/작성기한 기록, 복사 문구 끝에 대가성 문구 자동 추가
6. 점수·도움 수·랭킹은 화면에서 수동 기록(`stats` 표)

## 미구현 (이유)
- 쿠팡 목록 자동 수집·자동 입력·자동 제출: 이용약관이 사전 승인 없는 자동화 접근을 금지 → **하지 않음** (`notes/POLICY.md`)
- 음성: 폰 키보드 받아쓰기로 메모 칸에 입력(별도 음성 인식 없음)
- Telegram Mini App: 화면에 Telegram 연동·initData(HMAC) 검증 구현됨(테스트 통과). 봇 토큰, 외부 접속 경로(터널/호스팅)는 PC에서 연결 필요. `CRA_BOT_TOKEN`+`CRA_OWNER_ID` 설정 시에만 인증 모드
- 사진: 경로 메모 칸만 있음. 사진을 외부로 보내지 않음
