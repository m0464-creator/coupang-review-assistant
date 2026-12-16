# PC에서 한꺼번에 할 일

1. GitHub에서 비공개 빈 저장소 `coupang-review-assistant` 생성 후
   ```powershell
   cd C:\coupang-review-assistant
   git remote add origin https://github.com/m0464-creator/coupang-review-assistant.git
   git push -u origin main
   ```
2. `python -m cra serve` 실행 → 브라우저에서 http://127.0.0.1:8765 → 미작성 목록 몇 줄 붙여넣기
   (파서가 못 읽는 줄이 있으면 그 형식 샘플을 Claude에게 알려주기)
3. 항목마다 실제 사용 경험 메모 입력 → Claude에게 "쿠팡 후기 초안 작성" 요청
4. 승인 → [문구 복사] → 쿠팡에서 직접 붙여넣고 제출 → [제출 완료]
5. (선택) 블로그 잠금 위치 확인: `C:\AI_Assistant\naver-ledger\naver-worker.lock`, `C:\AI_Assistant\taraelog-worker.lock`
6. (선택) Telegram 연동: BotFather에서 새 봇 생성 → 환경변수 `CRA_BOT_TOKEN`, `CRA_OWNER_ID`(본인 Telegram 숫자 ID) 설정. 토큰은 채팅·저장소에 쓰지 말 것
   - Mini App: `python -m cra serve` + 외부 접속 경로(예: cloudflared 터널 → 127.0.0.1:8765)를 BotFather 메뉴 버튼 URL로 등록
   - 마감 알림: `python -m cra remind` (D-3 이내·기한 지난 항목 전송). 예약 실행은 소유자가 직접 작업 스케줄러에 등록(코드는 등록하지 않음)
7. (선택) 쿠팡 자동화가 꼭 필요하면 쿠팡 고객센터/제휴 문의로 사전 승인 가능 여부 확인
