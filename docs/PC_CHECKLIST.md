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
6. (선택) Telegram Mini App용: BotFather에서 새 봇 생성 후 토큰은 GitHub Secret으로만 저장
7. (선택) 쿠팡 자동화가 꼭 필요하면 쿠팡 고객센터/제휴 문의로 사전 승인 가능 여부 확인
