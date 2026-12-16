# 배포 (아이폰에서 쓰는 방법)

## 구조
- `docs/` = 서버 없는 정적 웹앱. 데이터는 **아이폰 브라우저 localStorage**에만 저장(서버·PC·블로그 시스템과 접점 0, 비용 0).
- GitHub Pages(별도 저장소)로 호스팅. 저장소에는 개인 데이터가 없으므로 공개 저장소여도 안전(`data/`는 .gitignore).
- 후기 초안: 앱 안 템플릿 초안(입력한 문장만 사용) 또는 [Claude 요청 복사] → Claude 채팅 → 결과 붙여넣기. API 키·비용 없음.
- 품질 검사(링크, 중복 문장, 체험단 200자·사진, 과장 표현, 메모에 없는 숫자)는 복사 전에 자동 실행, 오류가 있으면 복사 버튼 잠김.

> **갱신:** AI 후기 생성·캡처 인식은 `worker/` (Cloudflare Worker)로 제공. 설정 절차 전체는 `notes/CODEX_HANDOFF.md`(Codex 우선), 비용·보안은 `notes/ARCHITECTURE_COSTS.md`. 아래는 AI 없이 정적 앱만 쓰는 최소 절차.

## 1회 설정 (소유자, 약 2분)
1. GitHub에서 저장소 `coupang-review-assistant` 생성(Public, 빈 저장소).
2. PC에서:
   ```powershell
   cd C:\coupang-review-assistant
   git remote add origin https://github.com/m0464-creator/coupang-review-assistant.git
   git push -u origin main
   ```
3. 저장소 Settings → Pages → Source: `Deploy from a branch`, Branch: `main`, Folder: `/docs` 선택.
4. 아이폰 Safari에서 `https://m0464-creator.github.io/coupang-review-assistant/` 열기 → 공유 → **홈 화면에 추가**.
(Telegram에서 쓰려면 BotFather 메뉴 버튼 URL에 같은 주소 등록. 선택사항.)

## 검증된 것 / 아닌 것
- 검증: 로직 node 테스트, 아이폰 크기(375x812) 브라우저에서 등록→작성→검사→복사→완료→다음 상품, 체험단 규칙, 새로고침 후 데이터 유지.
- 미검증: 실제 아이폰 Safari의 클립보드·받아쓰기, 실제 Pages 배포.
