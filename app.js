/* AI 비서실 대시보드 — 프런트엔드 전체 로직
 *
 * 비밀값은 하나도 들어 있지 않습니다. 여기 있는 것은 공개 값 두 개
 * (GOOGLE_CLIENT_ID, RELAY_BASE_URL)뿐이고, 그것도 config.js에서 읽습니다.
 *
 * 세션 토큰은 sessionStorage에만 저장합니다. 탭을 닫으면 사라지고,
 * 서버가 401을 주면 즉시 로그아웃 화면으로 돌아갑니다.
 */
(function () {
  "use strict";

  var CFG = window.AI_OFFICE_CONFIG || {};
  var RELAY = String(CFG.RELAY_BASE_URL || "").trim().replace(/\/+$/, "");
  var CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "").trim();

  var KEY = {
    token: "ai_office.session_token",
    mode: "ai_office.chat_mode",
    turns: "ai_office.meeting_turns",
    deskTarget: "ai_office.desk_target",
    roomTarget: "ai_office.room_target"
  };

  var POLL_MS = { desk: 25000, room: 28000 };
  var TURN_CHOICES = [4, 6, 8];
  var CHAT_LIMIT = 200;

  var SPEAKERS = {
    web: { key: "muse", label: "메타 뮤즈", glyph: "✨" },
    "agent-room": { key: "muse", label: "메타 뮤즈", glyph: "✨" },
    pickle: { key: "pickle", label: "피클AI", glyph: "🥒" },
    me: { key: "me", label: "나", glyph: "🙂" }
  };

  var state = {
    token: "",
    email: "",
    tab: "desk",
    mode: "once",
    turns: 4,
    deskTarget: "muse",
    roomTarget: "pickle",
    items: [],
    compact: false,
    sending: false,
    fetching: false,
    pollTimer: null,
    pendingAck: {},
    lastSync: null,
    googleRequested: false
  };

  /* ----------------------------------------------------------- utilities */

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function sget(key) {
    try {
      return window.sessionStorage.getItem(key);
    } catch (error) {
      return null;
    }
  }

  function sset(key, value) {
    try {
      window.sessionStorage.setItem(key, String(value));
    } catch (error) {
      /* storage may be blocked; the app still works for this page */
    }
  }

  function sdel(key) {
    try {
      window.sessionStorage.removeItem(key);
    } catch (error) {
      /* ignore */
    }
  }

  function formatTime(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    try {
      return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
    } catch (error) {
      return "";
    }
  }

  function isMeeting(item) {
    return Boolean(item && item.meeting_id);
  }

  function isPending(item) {
    return item && item.status === "pending";
  }

  function speakerOf(item) {
    return SPEAKERS[item && item.source] || SPEAKERS.web;
  }

  function stripMeetingPrefix(message) {
    return String(message || "").replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*/, "");
  }

  function targetLabel(target) {
    return target === "pickle" ? "피클AI" : "메타 뮤즈";
  }

  function meetingMinutes(turns) {
    return Math.round(turns * 2.5);
  }

  var toastTimer = null;

  function toast(message) {
    var node = $("toast");
    if (!node) return;
    node.textContent = message;
    node.hidden = false;
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      node.hidden = true;
    }, 4200);
  }

  /* --------------------------------------------------------------- error */

  function ApiError(status, message) {
    this.name = "ApiError";
    this.status = status;
    this.message = message;
  }
  ApiError.prototype = Object.create(Error.prototype);
  ApiError.prototype.constructor = ApiError;

  function AuthError(message) {
    this.name = "AuthError";
    this.message = message || "unauthorized";
  }
  AuthError.prototype = Object.create(Error.prototype);
  AuthError.prototype.constructor = AuthError;

  async function readJson(response) {
    try {
      return await response.json();
    } catch (error) {
      return null;
    }
  }

  async function readDetail(response) {
    var body = await readJson(response);
    if (body && typeof body.detail === "string") return body.detail;
    if (body && body.detail) return JSON.stringify(body.detail);
    return response.statusText || "HTTP " + response.status;
  }

  /* ----------------------------------------------------------------- api */

  async function api(path, options) {
    options = options || {};
    if (!RELAY) throw new ApiError(0, "릴레이 주소가 설정되지 않았어요 (config.js).");

    var headers = {};
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (state.token) headers["Authorization"] = "Bearer " + state.token;

    var response;
    try {
      response = await fetch(RELAY + path, {
        method: options.method || "GET",
        headers: headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body)
      });
    } catch (error) {
      throw new ApiError(0, "릴레이에 연결하지 못했어요. 네트워크나 Render 상태를 확인해 주세요.");
    }

    if (response.status === 401) {
      var reason = await readDetail(response);
      signOut("세션이 만료됐어요. 다시 로그인해 주세요.");
      throw new AuthError(reason);
    }
    if (!response.ok) {
      throw new ApiError(response.status, await readDetail(response));
    }
    return response.json();
  }

  /* ---------------------------------------------------------------- auth */

  function configProblem() {
    if (!RELAY || RELAY.indexOf("YOUR") !== -1) {
      return "config.js의 RELAY_BASE_URL에 Render 주소를 넣어 주세요.";
    }
    if (!CLIENT_ID || CLIENT_ID.indexOf("YOUR") !== -1) {
      return "config.js의 GOOGLE_CLIENT_ID에 구글 클라이언트 ID를 넣어 주세요.";
    }
    return "";
  }

  function setLoginStatus(message, isInfo) {
    var node = $("login-status");
    if (!node) return;
    node.textContent = message || "";
    node.classList.toggle("is-info", Boolean(isInfo));
  }

  function showLogin(message, isInfo) {
    $("boot").hidden = true;
    $("app-view").hidden = true;
    $("login-view").hidden = false;
    setLoginStatus(message || "", isInfo !== false);
  }

  function signOut(message) {
    state.token = "";
    state.email = "";
    state.items = [];
    sdel(KEY.token);
    stopPolling();
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (error) {
        /* ignore (script may not be loaded) */
      }
    }
    showLogin(message || "로그아웃했어요. 다시 로그인해 주세요.", true);
  }

  function waitForGoogle(timeoutMs) {
    return new Promise(function (resolve) {
      var started = Date.now();
      (function tick() {
        if (window.google && window.google.accounts && window.google.accounts.id) {
          resolve(true);
          return;
        }
        if (Date.now() - started > timeoutMs) {
          resolve(false);
          return;
        }
        window.setTimeout(tick, 200);
      })();
    });
  }

  async function initGoogle() {
    var loaded = await waitForGoogle(12000);
    if (!loaded) {
      setLoginStatus(
        "구글 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인하고 새로고침해 주세요.",
        false
      );
      return;
    }
    try {
      window.google.accounts.id.initialize({
        client_id: CLIENT_ID,
        callback: handleCredential,
        auto_select: false,
        cancel_on_tap_outside: true,
        ux_mode: "popup"
      });
      window.google.accounts.id.renderButton($("google-btn"), {
        type: "standard",
        theme: "outline",
        size: "large",
        shape: "pill",
        text: "signin_with",
        logo_alignment: "center",
        locale: "ko",
        width: 300
      });
    } catch (error) {
      setLoginStatus("구글 로그인을 시작하지 못했어요. 새로고침해 주세요.", false);
    }
  }

  async function handleCredential(response) {
    if (!response || !response.credential) return;
    setLoginStatus("구글 계정을 확인하는 중…", true);
    var result;
    try {
      result = await fetch(RELAY + "/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential: response.credential })
      });
    } catch (error) {
      setLoginStatus("릴레이에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.", false);
      return;
    }
    var body = await readJson(result);
    if (!result.ok) {
      if (result.status === 403) {
        setLoginStatus("허용 목록에 없는 계정이에요. 주인 계정으로 로그인해 주세요.", false);
      } else if (result.status === 503) {
        setLoginStatus("릴레이에 GOOGLE_CLIENT_ID가 아직 설정되지 않았어요.", false);
      } else if (body && typeof body.detail === "string") {
        setLoginStatus("로그인하지 못했어요: " + body.detail, false);
      } else {
        setLoginStatus("로그인하지 못했어요. 다시 시도해 주세요.", false);
      }
      return;
    }

    state.token = body.token;
    state.email = body.email || "";
    sset(KEY.token, body.token);
    setLoginStatus("", true);
    enterApp();
  }

  /* ----------------------------------------------------------- app shell */

  function loadPrefs() {
    state.mode = sget(KEY.mode) === "meeting" ? "meeting" : "once";
    var turns = parseInt(sget(KEY.turns), 10);
    state.turns = TURN_CHOICES.indexOf(turns) === -1 ? 4 : turns;
    state.deskTarget = sget(KEY.deskTarget) === "pickle" ? "pickle" : "muse";
    state.roomTarget = sget(KEY.roomTarget) === "muse" ? "muse" : "pickle";
  }

  function enterApp() {
    $("boot").hidden = true;
    $("login-view").hidden = true;
    $("app-view").hidden = false;
    $("user-email").textContent = state.email || "";
    applyComposerState();
    setTab(state.tab);
    syncFeed({ initial: true });
  }

  function setTab(tab) {
    state.tab = tab === "room" ? "room" : "desk";
    var tabs = document.querySelectorAll(".tab");
    Array.prototype.forEach.call(tabs, function (button) {
      var active = button.getAttribute("data-tab") === state.tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
    var desk = $("tab-desk");
    var room = $("tab-room");
    desk.hidden = state.tab !== "desk";
    desk.classList.toggle("is-active", state.tab === "desk");
    room.hidden = state.tab !== "room";
    room.classList.toggle("is-active", state.tab === "room");
    startPolling();
    renderAll();
    if (state.tab === "room") scrollChatToEnd(true);
    if (state.token) ackDisplayed();
  }

  /* ------------------------------------------------------------- polling */

  function startPolling() {
    stopPolling();
    var delay = state.tab === "room" ? POLL_MS.room : POLL_MS.desk;
    state.pollTimer = window.setInterval(function () {
      if (document.hidden) return;
      syncFeed({});
    }, delay);
  }

  function stopPolling() {
    if (state.pollTimer) {
      window.clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  async function syncFeed(options) {
    options = options || {};
    if (!state.token || state.fetching) return;
    state.fetching = true;
    try {
      var data = await api("/api/agent-chat/feed?limit=" + CHAT_LIMIT);
      state.items = data.items || [];
      state.lastSync = new Date();
      renderAll();
      await ackDisplayed();
      if (options.scroll !== false) scrollChatToEnd(Boolean(options.initial));
    } catch (error) {
      if (error instanceof AuthError) return;
      updateStatusLines(error.message);
      if (!options.silent) toast(error.message);
    } finally {
      state.fetching = false;
    }
  }

  /* 서버가 준 acked 값을 믿되, 이 화면에 실제로 그려진 항목만 확인 처리한다. */
  async function ackDisplayed() {
    var done = state.items.filter(function (item) {
      return item.status === "done" && !item.acked;
    });
    var visible = state.tab === "room" ? done : done.filter(function (item) {
      return !isMeeting(item);
    });
    var ids = [];
    for (var i = 0; i < visible.length; i += 1) {
      var id = visible[i].id;
      if (!state.pendingAck[id]) ids.push(id);
    }
    if (!ids.length) return;

    for (var j = 0; j < ids.length; j += 1) state.pendingAck[ids[j]] = true;
    try {
      await api("/api/muse-chat/ack", { method: "POST", body: { ids: ids } });
      for (var k = 0; k < state.items.length; k += 1) {
        if (ids.indexOf(state.items[k].id) !== -1) state.items[k].acked = true;
      }
    } catch (error) {
      for (var m = 0; m < ids.length; m += 1) delete state.pendingAck[ids[m]];
    }
  }

  /* ------------------------------------------------------------ rendering */

  function renderAll() {
    renderRoom();
    renderDesk();
    updateStatusLines();
  }

  function updateStatusLines() {
    var pendingAll = state.items.filter(isPending);
    var pendingOneOff = pendingAll.filter(function (item) {
      return !isMeeting(item);
    });

    var deskStatus = $("desk-status");
    if (pendingOneOff.length) {
      deskStatus.textContent = "답변을 기다리는 지시 " + pendingOneOff.length + "건 · 25초마다 확인";
    } else {
      deskStatus.textContent = "25초마다 새 답변을 확인해요";
    }

    var roomStatus = $("room-status");
    if (pendingAll.length) {
      roomStatus.textContent = "다음 답변을 기다려요 · 28초마다 확인";
    } else if (state.items.length) {
      roomStatus.textContent = "모든 답변이 도착했어요 · 28초마다 확인";
    } else {
      roomStatus.textContent = "28초마다 동기화해요";
    }
  }

  function avatar(speakerKey, glyph) {
    var node = el("span", "avatar " + speakerKey, glyph);
    node.setAttribute("aria-hidden", "true");
    return node;
  }

  function metaRow(speaker, item, time) {
    var meta = el("div", "msg-meta");
    meta.appendChild(el("span", "msg-name", speaker.label));
    if (isMeeting(item)) {
      meta.appendChild(el("span", "turn-chip", "회의 " + item.turn_index + "/" + item.max_turns));
    }
    if (time) meta.appendChild(el("span", "", time));
    return meta;
  }

  function buildUserMessage(item) {
    var text = isMeeting(item) ? item.topic || stripMeetingPrefix(item.message) : item.message;
    var row = el("div", "msg me");
    row.appendChild(avatar("me", SPEAKERS.me.glyph));
    var col = el("div", "msg-col");
    col.appendChild(metaRow(SPEAKERS.me, item, formatTime(item.created_at)));
    col.appendChild(el("div", "bubble me", text));
    row.appendChild(col);
    return row;
  }

  function buildAgentMessage(item) {
    var speaker = speakerOf(item);
    var row = el("div", "msg " + speaker.key);
    row.appendChild(avatar(speaker.key, speaker.glyph));
    var col = el("div", "msg-col");
    col.appendChild(metaRow(speaker, item, formatTime(item.replied_at || item.created_at)));
    col.appendChild(el("div", "bubble " + speaker.key, item.reply));
    row.appendChild(col);
    return row;
  }

  function buildPendingMessage(item) {
    var speaker = speakerOf(item);
    var row = el("div", "msg " + speaker.key);
    row.appendChild(avatar(speaker.key, speaker.glyph));
    var col = el("div", "msg-col");
    col.appendChild(metaRow(speaker, item, ""));
    var bubble = el("div", "bubble typing");
    bubble.appendChild(el("span", "", "답변을 준비 중이에요"));
    var dots = el("span", "dots");
    dots.appendChild(el("i"));
    dots.appendChild(el("i"));
    dots.appendChild(el("i"));
    bubble.appendChild(dots);
    col.appendChild(bubble);
    row.appendChild(col);
    return row;
  }

  function buildRelayBadge(item) {
    var speaker = speakerOf(item);
    var label =
      "🤝 회의 " +
      item.turn_index +
      "/" +
      item.max_turns +
      " · " +
      speaker.label +
      "에게 " +
      (item.status === "done" ? "전달 완료" : "전달 중");
    return el("div", "relay-badge", label);
  }

  function renderRoom() {
    var log = $("chat-log");
    var stick = isAtBottom(log);
    var fragment = document.createDocumentFragment();

    if (!state.items.length) {
      var empty = el("div", "empty");
      empty.appendChild(el("div", "", "아직 대화가 없어요."));
      empty.appendChild(el("div", "", "아래에서 1회 질문을 하거나 🤝 자동 회의를 켜 보세요."));
      fragment.appendChild(empty);
    } else {
      for (var i = 0; i < state.items.length; i += 1) {
        var item = state.items[i];
        if (isMeeting(item) && item.turn_index >= 2) fragment.appendChild(buildRelayBadge(item));
        if (!isMeeting(item) || item.turn_index === 1) fragment.appendChild(buildUserMessage(item));
        if (item.reply) fragment.appendChild(buildAgentMessage(item));
        else if (isPending(item)) fragment.appendChild(buildPendingMessage(item));
      }
    }

    log.textContent = "";
    log.appendChild(fragment);
    log.classList.toggle("is-compact", state.compact);
    if (stick) scrollChatToEnd(true);
  }

  function buildDeskItem(item) {
    var card = el("article", "desk-item");
    var top = el("div", "desk-item-top");
    var speaker = speakerOf(item);
    top.appendChild(el("span", "chip " + speaker.key, speaker.label));
    if (isPending(item)) top.appendChild(el("span", "chip pending", "대기 중"));
    else top.appendChild(el("span", "chip done", "답변 도착"));
    card.appendChild(top);
    card.appendChild(el("p", "desk-message", item.message));
    if (item.reply) card.appendChild(el("p", "desk-reply", item.reply));
    card.appendChild(el("p", "desk-time", formatTime(item.replied_at || item.created_at)));
    return card;
  }

  function renderDesk() {
    var list = $("desk-list");
    var oneOff = state.items
      .filter(function (item) {
        return !isMeeting(item);
      })
      .slice()
      .reverse();

    list.textContent = "";
    if (!oneOff.length) {
      list.appendChild(
        el("div", "empty", "아직 지시가 없어요. 위에서 대상을 고르고 한 번만 물어보세요.")
      );
      return;
    }
    for (var i = 0; i < oneOff.length; i += 1) list.appendChild(buildDeskItem(oneOff[i]));
  }

  function isAtBottom(node) {
    if (!node) return true;
    return node.scrollHeight - node.scrollTop - node.clientHeight < 90;
  }

  function scrollChatToEnd(force) {
    var log = $("chat-log");
    if (!log) return;
    if (!force && !isAtBottom(log)) return;
    log.scrollTop = log.scrollHeight;
  }

  /* ------------------------------------------------------------- composer */

  function applyComposerState() {
    var meeting = state.mode === "meeting";

    Array.prototype.forEach.call(document.querySelectorAll("[data-mode]"), function (button) {
      var active = button.getAttribute("data-mode") === state.mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });

    $("turn-pills").hidden = !meeting;
    Array.prototype.forEach.call(document.querySelectorAll("[data-turns]"), function (button) {
      var active = parseInt(button.getAttribute("data-turns"), 10) === state.turns;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });

    $("room-target-wrap").hidden = meeting;
    $("room-target").value = state.roomTarget;

    Array.prototype.forEach.call(document.querySelectorAll("[data-desk-target]"), function (button) {
      var active = button.getAttribute("data-desk-target") === state.deskTarget;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });

    var input = $("chat-input");
    var hint = $("composer-hint");
    if (meeting) {
      input.placeholder = state.turns + "턴 회의 안건을 적어 주세요";
      hint.textContent =
        "자동 회의 " +
        state.turns +
        "턴 · 뮤즈와 피클AI가 번갈아 답해요 · 약 " +
        meetingMinutes(state.turns) +
        "분";
    } else {
      input.placeholder = "한 번만 물어볼 내용을 적어 주세요";
      hint.textContent =
        "한 번 묻고 한 번 답해요. 받는 사람: " + targetLabel(state.roomTarget) + ".";
    }
    autoGrow(input);
  }

  function autoGrow(textarea) {
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = Math.min(textarea.scrollHeight || 44, 132) + "px";
  }

  async function sendFromRoom() {
    var input = $("chat-input");
    var text = input.value.trim();
    if (!text || state.sending) return;
    state.sending = true;
    $("chat-send").disabled = true;
    try {
      var body = { message: text };
      if (state.mode === "meeting") {
        body.meeting_turns = state.turns;
      } else {
        body.meeting_turns = 1;
        body.target = state.roomTarget;
      }
      await api("/api/muse-chat/send", { method: "POST", body: body });
      input.value = "";
      autoGrow(input);
      await syncFeed({ scroll: true });
    } catch (error) {
      if (!(error instanceof AuthError)) toast(error.message);
    } finally {
      state.sending = false;
      $("chat-send").disabled = false;
    }
  }

  async function sendFromDesk() {
    var input = $("desk-input");
    var text = input.value.trim();
    if (!text || state.sending) return;
    state.sending = true;
    $("desk-send").disabled = true;
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: { message: text, target: state.deskTarget, meeting_turns: 1 }
      });
      input.value = "";
      await syncFeed({});
      toast(state.deskTarget === "pickle" ? "피클AI에게 전달했어요." : "메타 뮤즈에게 전달했어요.");
    } catch (error) {
      if (!(error instanceof AuthError)) toast(error.message);
    } finally {
      state.sending = false;
      $("desk-send").disabled = false;
    }
  }

  /* --------------------------------------------------------------- events */

  function bindEvents() {
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (button) {
      button.addEventListener("click", function () {
        setTab(button.getAttribute("data-tab"));
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll("[data-mode]"), function (button) {
      button.addEventListener("click", function () {
        state.mode = button.getAttribute("data-mode") === "meeting" ? "meeting" : "once";
        sset(KEY.mode, state.mode);
        applyComposerState();
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll("[data-turns]"), function (button) {
      button.addEventListener("click", function () {
        var turns = parseInt(button.getAttribute("data-turns"), 10);
        if (TURN_CHOICES.indexOf(turns) === -1) return;
        state.turns = turns;
        sset(KEY.turns, turns);
        applyComposerState();
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll("[data-desk-target]"), function (button) {
      button.addEventListener("click", function () {
        state.deskTarget = button.getAttribute("data-desk-target") === "pickle" ? "pickle" : "muse";
        sset(KEY.deskTarget, state.deskTarget);
        applyComposerState();
      });
    });

    $("room-target").addEventListener("change", function (event) {
      state.roomTarget = event.target.value === "muse" ? "muse" : "pickle";
      sset(KEY.roomTarget, state.roomTarget);
      applyComposerState();
    });

    $("compact-btn").addEventListener("click", function () {
      state.compact = !state.compact;
      var button = $("compact-btn");
      button.textContent = state.compact ? "되돌리기" : "정리";
      button.setAttribute("aria-pressed", state.compact ? "true" : "false");
      $("chat-log").classList.toggle("is-compact", state.compact);
    });

    $("logout-btn").addEventListener("click", function () {
      signOut("로그아웃했어요. 다시 로그인해 주세요.");
    });

    $("composer").addEventListener("submit", function (event) {
      event.preventDefault();
      sendFromRoom();
    });

    $("desk-send").addEventListener("click", function () {
      sendFromDesk();
    });

    bindEnter($("chat-input"), sendFromRoom);
    bindEnter($("desk-input"), sendFromDesk);

    $("chat-input").addEventListener("input", function (event) {
      autoGrow(event.target);
    });

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && state.token) syncFeed({ silent: true });
    });
  }

  function bindEnter(textarea, handler) {
    textarea.addEventListener("keydown", function (event) {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      handler();
    });
  }

  /* ----------------------------------------------------------------- boot */

  async function boot() {
    loadPrefs();
    bindEvents();

    var problem = configProblem();
    if (problem) {
      showLogin(problem, false);
      return;
    }

    var saved = sget(KEY.token);
    if (saved) {
      state.token = saved;
      try {
        var me = await api("/api/auth/me");
        state.email = me.email || "";
        enterApp();
        return;
      } catch (error) {
        if (error instanceof AuthError) return; /* signOut already showed the login screen */
        /* 네트워크 문제일 뿐일 수 있으니 토큰은 지우지 않습니다. */
        showLogin(error.message + " 새로고침하면 다시 시도합니다.", false);
        return;
      }
    }

    showLogin("", true);
    if (!state.googleRequested) {
      state.googleRequested = true;
      initGoogle();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
