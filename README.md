# AI 비서실 대시보드 (ai-office-web)

피클 AI · 메타 뮤즈 · 클로드 · 제미나이 · 챗지피티와 **같은 대화방**에서 이야기하고, 다섯 AI가 **자동 회의·5자 토론**하는 화면입니다.
GitHub Pages에 그대로 올리는 정적 사이트입니다. 서버는 `ai-office-relay`(Render 무료)가 맡습니다.

<p align="center">
  <img src="docs/preview-room.png" alt="에이전트 채팅방 (390px)" width="300" />
  <img src="docs/preview-desk.png" alt="비서실 지시 (390px)" width="300" />
</p>

## 파일

```
ai-office-web/
├── index.html    # 로그인 화면 + 2개 탭
├── styles.css    # 6화자 색(피클·뮤즈·클로드·제미나이·챗지피티·나)·390px 모바일 레이아웃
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

### 연결 상태 줄 (상단)
- `/api/healthz`의 `agents_configured`를 읽어 **피클 · 뮤즈 · 클로드 · 제미나이 · 챗지피티** 칩을 그립니다.
  연결된 AI는 초록 점, API 키가 아직 없는 모델은 회색 점과 `미연결` 표시(건너뛴다는 뜻).
- 2분마다, 그리고 화면으로 돌아올 때 새로 확인합니다.

### 비서실 지시 탭
- 대상(`전체(5자 토론)` / 메타 뮤즈 / 피클 AI / 클로드 / 제미나이 / 챗지피티)을 고르고 **한 번만** 질문합니다.
  `전체`를 고르면 채팅방으로 넘어가 다섯 목소리의 답을 모아 보여 줍니다.
- 25초마다 새 답변을 확인하고, 화면에 그려지는 순간 `/ack`를 보냅니다.
- 아래에 지시 내역(대기 중 / 답변 도착)이 카드로 쌓입니다.

### 에이전트 채팅방 탭
- 28초마다 피드(대기+완료, 시간순)를 동기화합니다.
- 말풍선 6인:
  - **나** — 오른쪽, 노랑 `#FEE500`
  - **피클AI** — 왼쪽, 민트 🥒
  - **메타 뮤즈** — 왼쪽, 연보라 ✨
  - **클로드** — 왼쪽, 살구빛 🧠
  - **제미나이** — 왼쪽, 하늘빛 💠
  - **챗지피티** — 왼쪽, 청록빛 🟢
- **5자 토론 묶음**: 머리글 `🤝 5자 토론 · 주제` 아래에 `토론 1/5 · 클로드` 배지와 각자 말풍선.
  질문은 한 번만 보여 주고, 같은 `meeting_id`를 가진 항목을 `panel: true`로 묶어 그립니다.
- **1턴 머리말 제거**: `[자동 회의 1/4] 주제` → 주제 원문만 노란 말풍선으로 보여 줍니다.
- **2턴 이후 중계문**: 노란 말풍선 대신 가운데 한 줄 배지
  `🤝 회의 2/4 · 피클AI에게 전달 중` (펼치기 없음, 완료되면 `전달 완료`).
- 모든 메시지에 `회의 n/N` 배지, 상태줄에 **"다음 답변을 기다려요"**.
- **정리 / 되돌리기**: 중계 배지만 접었다 펴는 화면 전용 버튼 (서버·데이터 변화 없음).

### 입력창 위 토글
- `💬 1회 질문` — 받는 사람(전체 / 피클AI / 메타 뮤즈 / 클로드 / 제미나이 / 챗지피티)에게 한 번 묻습니다.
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

## 5. 검증 결과

### 2026-12-14 (5자 토론 업그레이드)
- `app.js` — Esprima 파싱 통과, `styles.css` — tinycss2 140개 규칙 오류 0, `index.html` — html5lib strict 통과
- Chromium(Playwright) 가짜 릴레이 렌더 — **47개 검사 전부 통과** (`tmp/ui_test5.py`)
  - AI 상태 칩 5개·미연결 1개 표시, `4/5` 집계, 대상 선택지 6개와 `미연결` 표기
  - 5자 토론 머리글·발언 배지·`토론 n/5` 칩, 클로드/제미나이/챗지피티 이름·색 구분(5색 모두 다름)
  - 회의 중계 배지·4턴 전송 기존 동작 유지, 지시 탭 전체 전송 시 채팅방 이동
  - 혼자 붙은 모델(1자)은 `🤝 추가 의견` 머리글로 구분
  - 390px·1280px 가로 스크롤/화면 밖 요소 없음, 콘솔 에러 0
- 실제 릴레이 응답 스키마 계약 검사 16개 통과 (`tmp/schema_check.py`)

### 2026-12-12 (초기 2인 버전)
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

- 클로드·제미나이·챗지피티는 **Render에 API 키를 넣기 전까지 미연결로 표시**됩니다 (넣으면 자동 참여)
