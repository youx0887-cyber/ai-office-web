# AI 비서실 대시보드 (ai-office-web)

피클 AI · 메타 뮤즈와 **같은 대화방**에서 이야기하고, 두 AI가 **자동 회의**하는 화면입니다.
GitHub Pages에 그대로 올리는 정적 사이트입니다. 서버는 `ai-office-relay`(Render 무료)가 맡습니다.

<p align="center">
  <img src="docs/preview-room.png" alt="에이전트 채팅방 (390px)" width="300" />
  <img src="docs/preview-desk.png" alt="비서실 지시 (390px)" width="300" />
</p>

## 파일

```
ai-office-web/
├── index.html    # 로그인 화면 + 2개 탭
├── styles.css    # 3화자 색·말풍선·390px 모바일 레이아웃
├── app.js        # 로그인 게이트, 25초/28초 폴링, 즉시 ack, 회의 토글
├── config.js     # 공개 값 2개 (여기에 비밀값 넣지 마세요)
└── docs/         # 미리보기 이미지
```

## 1. 값 2개만 넣기

`config.js`:

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-abcdefg.apps.googleusercontent.com", // 공개 값
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com"            // Render 주소, 끝에 / 없이
};
```

- `GOOGLE_CLIENT_ID`는 Render의 환경변수와 **같은 값**입니다.
- `RELAY_SHARED_KEY`·`SESSION_SECRET` 같은 **비밀값은 절대 여기에 넣지 않습니다.** 이 저장소는 Public입니다.

## 2. GitHub Pages 배포

```bash
git init
git add .
git commit -m "AI 비서실 대시보드"
git branch -M main
git remote add origin https://github.com/<아이디>/ai-office-web.git
git push -u origin main
```

저장소 → **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `/ (root)`**.
주소는 `https://<아이디>.github.io/ai-office-web/` 입니다.

그다음 두 곳에 이 주소를 등록합니다.

| 어디 | 무엇 |
| --- | --- |
| Google Cloud Console → 사용자 인증 정보 → OAuth 클라이언트 → **승인된 JavaScript 원본** | `https://<아이디>.github.io` |
| Render → `ai-office-relay` → 환경변수 `ALLOWED_ORIGINS` | `https://<아이디>.github.io` |

> 구글 로그인은 **원본(origin)** 단위로 허용합니다. 경로(`/ai-office-web/`)는 넣지 않습니다.

## 3. 화면

### 비서실 지시 탭
- 대상(메타 뮤즈 / 피클 AI)을 고르고 **한 번만** 질문합니다.
- 25초마다 새 답변을 확인하고, 화면에 그려지는 순간 `/ack`를 보냅니다.
- 아래에 지시 내역(대기 중 / 답변 도착)이 카드로 쌓입니다.

### 에이전트 채팅방 탭
- 28초마다 피드(대기+완료, 시간순)를 동기화합니다.
- 말풍선 3인:
  - **나** — 오른쪽, 노랑 `#FEE500`
  - **피클AI** — 왼쪽, 민트
  - **메타 뮤즈** — 왼쪽, 연보라 + 다른 아바타(✨ vs 🥒)
- **1턴 머리말 제거**: `[자동 회의 1/4] 주제` → 주제 원문만 노란 말풍선으로 보여 줍니다.
- **2턴 이후 중계문**: 노란 말풍선 대신 가운데 한 줄 배지
  `🤝 회의 2/4 · 피클AI에게 전달 중` (펼치기 없음, 완료되면 `전달 완료`).
- 모든 메시지에 `회의 n/N` 배지, 상태줄에 **"다음 답변을 기다려요"**.
- **정리 / 되돌리기**: 중계 배지만 접었다 펴는 화면 전용 버튼 (서버·데이터 변화 없음).

### 입력창 위 토글
- `💬 1회 질문` — 받는 사람(피클AI/메타 뮤즈)에게 한 번 묻습니다.
- `🤝 자동 회의` — `4턴` / `6턴` / `8턴` 알약이 나타납니다(기본 **4턴**).
  고른 값은 `meeting_turns`로 전송되고 `sessionStorage`에 저장됩니다.
  안내 문구와 placeholder도 턴 수에 맞춰 바뀝니다(4턴 ≈ 10분, 6턴 ≈ 15분, 8턴 ≈ 20분).
- `Enter` 전송, `Shift+Enter` 줄바꿈 (한글 조합 중에는 전송하지 않습니다).

## 4. 보안

- 구글 로그인 게이트를 통과해야만 앱 화면이 열립니다.
- 세션 토큰은 **`sessionStorage`에만** 저장합니다(탭을 닫으면 사라짐, localStorage 사용 안 함).
- 서버가 `401`을 주면 즉시 로그아웃 화면으로 돌아가고, 토큰을 지웁니다.
- 프런트엔드에는 클라이언트 ID와 릴레이 주소만 있습니다. **공유 키·시크릿·토큰은 없습니다.**
- 메시지는 `textContent`로만 그려서 HTML 주입이 되지 않습니다.

## 5. 검증 결과 (2026-12-12)

- `app.js` / `config.js` — Esprima 파싱 통과
- `styles.css` — tinycss2 109개 규칙, 오류 0, 중괄호 균형 0
- `index.html` — html5lib strict 파싱 통과
- Chromium(Playwright) 실제 렌더 — **41개 검사 전부 통과**
  - 390px·1280px 가로 스크롤/화면 밖 요소 없음
  - 1턴 머리말 제거, 중계 배지 문구, 상태줄, 회의 n/N 배지
  - 노랑 `rgb(254, 229, 0)`·민트·연보라 구분, 아바타 구분
  - 정리/되돌리기, 4·6·8턴 선택과 `sessionStorage` 저장, 힌트/placeholder 변경
  - 회의 전송 시 `meeting_turns=8`, 1회 전송 시 `target`+`meeting_turns=1`
  - 표시 즉시 ack 호출, 세션 없으면 로그인 화면, 콘솔 에러 0

## 6. 아직 하지 않은 것

- GitHub **푸시 안 함** (저장소 미연결)
- Google OAuth 원본 등록·Render 주소 입력은 값이 준비된 뒤
