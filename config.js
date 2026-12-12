/* AI 비서실 대시보드 공개 설정
 *
 * 여기에는 공개 값만 넣습니다. 절대 넣으면 안 되는 것:
 *   RELAY_SHARED_KEY, SESSION_SECRET, GITHUB_TOKEN, 기타 비밀번호/키
 *
 * 1) GOOGLE_CLIENT_ID  — Google Cloud Console > 사용자 인증 정보 > OAuth 웹 클라이언트 ID
 *                        (Render의 GOOGLE_CLIENT_ID와 같은 값)
 * 2) RELAY_BASE_URL    — Render 웹 서비스 주소 (끝에 / 없이)
 */
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "YOUR_GOOGLE_CLIENT_ID.apps.googleusercontent.com",
  RELAY_BASE_URL: "https://YOUR-RELAY.onrender.com"
};
