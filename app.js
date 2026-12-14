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
  var HEALTH_MS = 120000;

  var SPEAKERS = {
    web: { key: "muse", label: "메타 뮤즈", glyph: "✨" },
    "agent-room": { key: "muse", label: "메타 뮤즈", glyph: "✨" },
    pickle: { key: "pickle", label: "피클AI", glyph: "🥒" },
    claude: { key: "claude", label: "클로드", glyph: "🧠" },
    gemini: { key: "gemini", label: "제미나이", glyph: "💠" },
    chatgpt: { key: "chatgpt", label: "챗지피티", glyph: "🟢" },
    me: { key: "me", label: "나", glyph: "🙂" }
  };

  /* 받는 사람 선택지: all = 5자 토론, 나머지는 그 AI 한 명만 */
  var TARGETS = [
    { value: "all", label: "전체 (5자 토론)", agent: null },
    { value: "muse", label: "메타 뮤즈", agent: "muse" },
    { value: "pickle", label: "피클 AI", agent: "pickle" },
    { value: "claude", label: "클로드", agent: "claude" },
    { value: "gemini", label: "제미나이", agent: "gemini" },
    { value: "chatgpt", label: "챗지피티", agent: "chatgpt" }
  ];

  var AGENT_ORDER = [
    { name: "pickle", label: "피클", glyph: "🥒" },
    { name: "muse", label: "뮤즈", glyph: "✨" },
    { name: "claude", label: "클로드", glyph: "🧠" },
    { name: "gemini", label: "제미나이", glyph: "💠" },
    { name: "chatgpt", label: "챗지피티", glyph: "🟢" }
  ];

  var state = {
    token: "",
    email: "",
    tab: "desk",
    mode: "once",
    turns: 4,
    deskTarget: "muse",
    roomTarget: "pickle",
    items: [],
    agents: null,
    health: null,
    compact: false,
    sending: false,
    fetching: false,
    pollTimer: null,
    healthTimer: null,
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

  function isPanel(item) {
    return Boolean(item && item.panel);
  }

  function speakerOf(item) {
    return SPEAKERS[item && item.source] || SPEAKERS.web;
  }

  function targetMeta(value) {
    for (var i = 0; i < TARGETS.length; i += 1) {
      if (TARGETS[i].value === value) return TARGETS[i];
    }
    return TARGETS[0];
  }

  function targetLabel(target) {
    return targetMeta(target).label;
  }

  function agentLabel(name) {
    for (var i = 0; i < AGENT_ORDER.length; i += 1) {
      if (AGENT_ORDER[i].name === name) return AGENT_ORDER[i].label;
    }
    return name;
  }

  /* null = 아직 모름, true = 연결됨, false = API 키 없음 */
  function agentConnected(name) {
    if (!state.agents) return null;
    if (state.agents[name] === undefined) return null;
    return Boolean(state.agents[name]);
  }

  function disconnectedModels() {
    return ["claude", "gemini", "chatgpt"].filter(function (name) {
      return agentConnected(name) === false;
    });
  }

  function stripMeetingPrefix(message) {
    return String(message || "").replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*/, "");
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
    var desk = sget(KEY.deskTarget);
    state.deskTarget = desk && isKnownTarget(desk) ? desk : "muse";
    var room = sget(KEY.roomTarget);
    state.roomTarget = room && isKnownTarget(room) ? room : "pickle";
  }

  function isKnownTarget(value) {
    for (var i = 0; i < TARGETS.length; i += 1) {
      if (TARGETS[i].value === value) return true;
    }
    return false;
  }

  function setSelectValue(select, value) {
    if (!select) return;
    for (var i = 0; i < select.options.length; i += 1) {
      if (select.options[i].value === value) {
        select.value = value;
        return;
      }
    }
    if (select.options.length) select.value = select.options[0].value;
  }

  /* 서버가 알려준 연결 상태로 선택지를 다시 그립니다 (미연결 모델은 표시만). */
  function fillTargetSelects() {
    ["desk-target", "room-target"].forEach(function (id) {
      var select = $(id);
      if (!select) return;
      var current = select.value;
      select.textContent = "";
      TARGETS.forEach(function (target) {
        var option = document.createElement("option");
        option.value = target.value;
        var connected = target.agent ? agentConnected(target.agent) : null;
        option.textContent = target.label + (connected === false ? " · 미연결" : "");
        select.appendChild(option);
      });
      setSelectValue(select, current);
    });
  }

  function enterApp() {
    $("boot").hidden = true;
    $("login-view").hidden = true;
    $("app-view").hidden = false;
    $("user-email").textContent = state.email || "";
    fillTargetSelects();
    applyComposerState();
    renderAgents();
    setTab(state.tab);
    syncFeed({ initial: true });
    loadHealth();
    startHealthWatch();
  }

  /* ------------------------------------------------------- agents status */

  async function loadHealth() {
    if (!RELAY) return;
    try {
      var response = await fetch(RELAY + "/api/healthz", { headers: { Accept: "application/json" } });
      if (!response.ok) return;
      var body = await response.json();
      state.health = body;
      state.agents = body && body.agents_configured ? body.agents_configured : null;
      renderAgents();
      fillTargetSelects();
      applyComposerState();
    } catch (error) {
      /* offline: keep whatever we had */
    }
  }

  function startHealthWatch() {
    if (state.healthTimer) window.clearInterval(state.healthTimer);
    state.healthTimer = window.setInterval(function () {
      if (document.hidden) return;
      loadHealth();
    }, HEALTH_MS);
  }

  function renderAgents() {
    var list = $("agents-list");
    if (!list) return;
    list.textContent = "";
    AGENT_ORDER.forEach(function (agent) {
      var connected = agentConnected(agent.name);
      var chip = el(
        "span",
        "agent-chip" + (connected === true ? " is-on" : connected === false ? " is-off" : "")
      );
      chip.setAttribute("role", "listitem");
      chip.appendChild(el("i", "dot"));
      chip.appendChild(el("span", "agent-glyph", agent.glyph));
      chip.appendChild(el("span", "", agent.label));
      chip.title =
        connected === false
          ? agent.label + " · API 키 미등록 (이번에는 건너뜀)"
          : connected === true
            ? agent.label + " · 연결됨"
            : agent.label + " · 확인 중";
      list.appendChild(chip);
    });

    var label = $("agents-label");
    if (!label) return;
    if (!state.agents) {
      label.textContent = "연결된 AI";
      return;
    }
    var off = AGENT_ORDER.filter(function (agent) {
      return agentConnected(agent.name) === false;
    }).length;
    label.textContent = off ? "연결된 AI · " + (AGENT_ORDER.length - off) + "/5" : "연결된 AI 5/5";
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
    if (isPanel(item)) {
      meta.appendChild(
        el("span", "turn-chip panel", "토론 " + item.turn_index + "/" + item.max_turns)
      );
    } else if (isMeeting(item)) {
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

  /* 5자 토론 묶음: 질문은 한 번만 보여 주고, 누가 말하는지 라벨로 구분합니다. */
  function buildPanelHead(item) {
    var head = el("div", "panel-head");
    var label = item.max_turns > 1 ? "🤝 " + item.max_turns + "자 토론" : "🤝 추가 의견";
    head.appendChild(el("span", "panel-chip", label));
    head.appendChild(
      el("span", "panel-topic", item.topic || stripMeetingPrefix(item.message))
    );
    return head;
  }

  function buildPanelBadge(item) {
    var speaker = speakerOf(item);
    var label =
      "토론 " +
      item.turn_index +
      "/" +
      item.max_turns +
      " · " +
      speaker.label +
      (item.status === "done" ? " 발언" : " 차례");
    return el("div", "relay-badge panel", label);
  }

  function renderRoom() {
    var log = $("chat-log");
    var stick = isAtBottom(log);
    var fragment = document.createDocumentFragment();

    if (!state.items.length) {
      var empty = el("div", "empty");
      empty.appendChild(el("div", "", "아직 대화가 없어요."));
      empty.appendChild(
        el("div", "", "아래에서 1회 질문을 하거나 🤝 자동 회의를 켜 보세요. 받는 사람을 전체로 하면 5명이 답해요.")
      );
      fragment.appendChild(empty);
    } else {
      for (var i = 0; i < state.items.length; i += 1) {
        var item = state.items[i];
        if (isPanel(item)) {
          if (item.turn_index === 1) fragment.appendChild(buildPanelHead(item));
          fragment.appendChild(buildPanelBadge(item));
          if (item.reply) fragment.appendChild(buildAgentMessage(item));
          else if (isPending(item)) fragment.appendChild(buildPendingMessage(item));
          continue;
        }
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
    setSelectValue($("room-target"), state.roomTarget);
    setSelectValue($("desk-target"), state.deskTarget);
    state.roomTarget = $("room-target").value || state.roomTarget;
    state.deskTarget = $("desk-target").value || state.deskTarget;

    var input = $("chat-input");
    var hint = $("composer-hint");
    var missing = disconnectedModels();
    if (meeting) {
      input.placeholder = state.turns + "턴 회의 안건을 적어 주세요";
      hint.textContent =
        "자동 회의 " +
        state.turns +
        "턴 · 뮤즈와 피클AI가 번갈아 답해요" +
        (missing.length === 3 ? "" : " · 클로드·제미나이·챗지피티도 한 번씩 의견을 보태요") +
        " · 약 " +
        meetingMinutes(state.turns) +
        "분";
    } else {
      input.placeholder = "한 번만 물어볼 내용을 적어 주세요";
      var meta = targetMeta(state.roomTarget);
      if (meta.value === "all") {
        hint.textContent =
          "5자 토론 · 피클·뮤즈·클로드·제미나이·챗지피티가 각자 답해요" +
          (missing.length ? " (미연결: " + missing.map(agentLabel).join("·") + ")" : "");
      } else {
        hint.textContent =
          "한 번 묻고 한 번 답해요. 받는 사람: " +
          meta.label +
          (agentConnected(meta.agent) === false ? " (아직 API 키 없음)" : "") +
          ".";
      }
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
      var result = await api("/api/muse-chat/send", { method: "POST", body: body });
      input.value = "";
      autoGrow(input);
      await syncFeed({ scroll: true });
      toast(afterSendMessage(result, state.mode === "meeting" ? "meeting" : body.target));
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
      var target = state.deskTarget;
      var result = await api("/api/muse-chat/send", {
        method: "POST",
        body: { message: text, target: target, meeting_turns: 1 }
      });
      input.value = "";
      await syncFeed({});
      toast(afterSendMessage(result, target));
      if (target === "all") setTab("room"); /* 토론은 채팅방에 쌓입니다 */
    } catch (error) {
      if (!(error instanceof AuthError)) toast(error.message);
    } finally {
      state.sending = false;
      $("desk-send").disabled = false;
    }
  }

  /* 보낸 뒤 무슨 일이 일어났는지 한 줄로 알려 줍니다 (미연결 모델 포함). */
  function afterSendMessage(result, target) {
    var agents = (result && result.agents) || {};
    var skipped = ["claude", "gemini", "chatgpt"].filter(function (name) {
      return agents[name] === "skipped";
    });
    var base;
    if (target === "meeting") {
      return (
        "자동 회의를 시작했어요 · 뮤즈와 피클이 번갈아 답해요" +
        (Object.keys(agents).some(function (name) {
          return agents[name] === "scheduled";
        })
          ? " · 모델 의견도 한 번씩 남겨요"
          : "")
      );
    }
    if (target === "all") {
      base = "토론을 시작했어요";
      var speakers = result && result.items ? result.items.length : 0;
      if (speakers > 1) base += " · " + speakers + "명이 답해요";
    } else if (agents[target] === "scheduled") {
      base = agentLabel(target) + "에게 보냈어요 · 답변이 도착하면 이 화면에 나와요";
    } else if (agents[target] === "skipped") {
      base = agentLabel(target) + "는 아직 API 키가 없어 답하지 못해요";
    } else {
      base = targetLabel(target) + "에게 전달했어요";
    }
    if (skipped.length && target === "all") {
      return base + " (" + skipped.map(agentLabel).join("·") + "는 미연결)";
    }
    return base;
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

    $("desk-target").addEventListener("change", function (event) {
      state.deskTarget = isKnownTarget(event.target.value) ? event.target.value : "muse";
      sset(KEY.deskTarget, state.deskTarget);
      applyComposerState();
    });

    $("room-target").addEventListener("change", function (event) {
      state.roomTarget = isKnownTarget(event.target.value) ? event.target.value : "pickle";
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
      if (document.hidden || !state.token) return;
      syncFeed({ silent: true });
      loadHealth();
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
