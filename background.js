// 通用消息封装插件 - 后台 Service Worker
// 职责：
//   1. 连接本地应用 ws://127.0.0.1:17890（断线自动重连）
//   2. 统一 JSON 协议：{ v:1, type: "hello"|"tabs"|"result"|"cmd", ... }
//   3. 校验域名白名单 + 每个域名的方法开关（子域名自动包含）
//   4. 把命令转发给对应标签页的 content script

importScripts("protocol.js");

// 该函数会被注入到标签页的每个 frame 中执行。
// 注意：不能引用外部变量，只能依赖 args 和浏览器原生 API。
function videoCommandInFrame(method, params) {
  const p = params || {};
  // 递归收集所有 video（含 Shadow DOM）
  function collectVideos(root, out) {
    out = out || [];
    try {
      const found = root.querySelectorAll("video");
      for (let i = 0; i < found.length; i++) out.push(found[i]);
      const els = root.querySelectorAll("*");
      for (let i = 0; i < els.length; i++) {
        if (els[i].shadowRoot) collectVideos(els[i].shadowRoot, out);
      }
    } catch (e) {
      /* ignore */
    }
    return out;
  }
  // PiP 元素可能在 Shadow DOM 内，递归查找
  function findPip(root) {
    try {
      const pip =
        root.pictureInPictureElement ||
        root.webkitPictureInPictureElement ||
        root.mozPictureInPictureElement;
      if (pip && pip.tagName && pip.tagName.toLowerCase() === "video")
        return pip;
      const els = root.querySelectorAll("*");
      for (let i = 0; i < els.length; i++) {
        if (els[i].shadowRoot) {
          const r = findPip(els[i].shadowRoot);
          if (r) return r;
        }
      }
    } catch (e) {
      /* ignore */
    }
    return null;
  }
  function area(v) {
    return (
      (v.clientWidth || 0) * (v.clientHeight || 0) ||
      ((v.videoWidth || 0) * (v.videoHeight || 0)) / 1000
    );
  }
  // B 站等用的是 Document Picture-in-Picture（整个 DOM 搬进独立 Window），
  // video 被移动到 documentPictureInPicture.window 里，必须去那里找。
  function docPipWindow() {
    try {
      if (
        window.documentPictureInPicture &&
        window.documentPictureInPicture.window
      ) {
        return window.documentPictureInPicture.window;
      }
    } catch (e) {
      /* ignore */
    }
    return null;
  }
  // 从某个 document（含 Shadow DOM）里挑出最合适的 video
  function pickFrom(doc) {
    if (!doc) return null;
    let v = findPip(doc);
    if (v) return v;
    try {
      const fs = doc.fullscreenElement || doc.webkitFullscreenElement;
      if (fs && fs.tagName && fs.tagName.toLowerCase() === "video") return fs;
    } catch (e) {
      /* ignore */
    }
    const a = collectVideos(doc);
    if (!a.length) return null;
    a.sort(function (x, y) {
      if (x.paused !== y.paused) return x.paused ? 1 : -1;
      return area(y) - area(x);
    });
    return a[0];
  }
  let source = "page";
  let v = pickFrom(document);
  const pipWin = docPipWindow();
  if (pipWin) {
    // Document PiP 打开时，优先控制小窗里的 video（真正在播的那个）
    const pv = pickFrom(pipWin.document);
    if (pv) {
      v = pv;
      source = "docPip";
    }
  }
  if (!v)
    return {
      ok: false,
      error: "no_video",
      data: { videos: collectVideos(document).length },
    };
  try {
    // play()/pause() 是异步的，调用后 v.paused 未必立刻更新；
    // 用「操作前的状态」推断结果，图标才不会错。
    let resultState = v.paused ? "paused" : "playing";
    switch (method) {
      case "video.toggle":
        if (v.paused) {
          v.play();
          resultState = "playing";
        } else {
          v.pause();
          resultState = "paused";
        }
        break;
      case "video.play":
        v.play();
        resultState = "playing";
        break;
      case "video.pause":
        v.pause();
        resultState = "paused";
        break;
      case "video.seek": {
        const delta = Number(p.delta || 0);
        let t = v.currentTime + delta;
        if (t < 0) t = 0;
        if (isFinite(v.duration) && v.duration > 0 && t > v.duration)
          t = v.duration;
        v.currentTime = t;
        break;
      }
      case "video.state":
        break;
      default:
        return { ok: false, error: "unknown_method" };
    }
    return {
      ok: true,
      data: {
        state: resultState,
        currentTime: v.currentTime || 0,
        duration: isFinite(v.duration) ? v.duration : 0,
        pip: !!(findPip(document) || docPipWindow()),
        source: source,
        selected: {
          paused: v.paused,
          area: (v.clientWidth || 0) * (v.clientHeight || 0),
          vw: v.videoWidth || 0,
          vh: v.videoHeight || 0,
          count: collectVideos(document).length,
        },
      },
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

let ws = null;
let domains = [];
let rules = {};
let reconnectTimer = null;
// 命令串行执行：避免状态轮询与用户操作并发导致结果乱序（图标回跳）
let cmdQueue = Promise.resolve();

// ---------- 权限 ----------

function domainEnabled(url) {
  const h = hostOf(url);
  if (!h) return false;
  return domains.some((d) => domainMatch(h, d));
}

function methodEnabled(url, method) {
  return domainEnabled(url) && methodAllowed(rules, hostOf(url), method);
}

function isVideoMethod(method) {
  return typeof method === "string" && method.indexOf("video.") === 0;
}

// ---------- 标签页 ----------

async function listTabs() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch (e) {
    return [];
  }
  return tabs
    .filter((t) => t.url && /^https?:/i.test(t.url))
    .map((t) => ({
      id: t.id,
      title: t.title || "(无标题)",
      url: t.url,
      host: hostOf(t.url),
      enabled: domainEnabled(t.url),
      active: !!t.active,
    }));
}

function send(obj) {
  if (ws && ws.readyState === 1) {
    try {
      ws.send(JSON.stringify(obj));
    } catch (e) {
      /* ignore */
    }
  }
}

async function pushTabs() {
  if (!ws || ws.readyState !== 1) return;
  const tabs = await listTabs();
  send({ v: PROTOCOL_VERSION, type: "tabs", tabs });
}

// ---------- 本地连接 ----------

// 本地程序的 HTTP 探测地址：未启动时 fetch 失败是静默的，
// 不会像直接 new WebSocket 那样在 chrome://extensions 里记一条运行时错误。
const PROBE_URL = "http://127.0.0.1:17890/health";
let probing = false;

function connect() {
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
  if (probing) return;
  probing = true;
  fetch(PROBE_URL, { mode: "no-cors", cache: "no-store" })
    .then(() => {
      probing = false;
      openSocket();
    })
    .catch(() => {
      probing = false;
      scheduleReconnect();
    });
}

function openSocket() {
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
  let sock;
  try {
    sock = new WebSocket(WS_URL);
  } catch (e) {
    scheduleReconnect();
    return;
  }
  ws = sock;
  sock.onopen = () => {
    send({
      v: PROTOCOL_VERSION,
      type: "hello",
      extensionId: chrome.runtime.id,
      version: chrome.runtime.getManifest().version,
      protocol: PROTOCOL_VERSION,
      methods: METHOD_NAMES,
    });
    pushTabs();
  };
  sock.onmessage = async (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch (e) {
      return;
    }
    if (!isCmd(msg)) return;
    cmdQueue = cmdQueue.then(() => handleCommand(msg)).catch(() => {});
  };
  sock.onclose = () => {
    if (ws === sock) {
      ws = null;
    }
    scheduleReconnect();
  };
  sock.onerror = () => {
    // 连接失败后浏览器一定会触发 onclose，由 onclose 负责清理与重连；
    // 这里不再调用 close()，避免产生多余的 WebSocket 状态错误。
  };
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, 1500);
}

// Service Worker 被回收后，标签页事件会把它唤醒；此时若尚未连接，顺便重新探测本地程序
function ensureConnected() {
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
  if (probing || reconnectTimer) return;
  connect();
}

function reply(reqId, ok, data, error) {
  send(makeResult(reqId, ok, data, error));
}

async function handleCommand(msg) {
  const { reqId, method, params } = msg;
  const p = params || {};
  try {
    if (method === "ping") {
      reply(reqId, true, { pong: true, protocol: PROTOCOL_VERSION });
      return;
    }
    if (method === "tabs.list") {
      reply(reqId, true, { tabs: await listTabs() });
      return;
    }
    if (method === "method.list") {
      reply(reqId, true, { methods: METHODS });
      return;
    }
    if (method === "video.diagnose") {
      const tabs = await listTabs();
      const out = [];
      for (const t of tabs) {
        try {
          const injected = await chrome.scripting.executeScript({
            target: { tabId: t.id, allFrames: true },
            world: "MAIN",
            func: () => {
              function coll(root, out) {
                out = out || [];
                try {
                  const f = root.querySelectorAll("video");
                  for (let i = 0; i < f.length; i++) {
                    out.push({
                      pip: !!root.pictureInPictureElement,
                      w: f[i].clientWidth,
                      h: f[i].clientHeight,
                      vw: f[i].videoWidth,
                      vh: f[i].videoHeight,
                      paused: f[i].paused,
                    });
                  }
                  const e = root.querySelectorAll("*");
                  for (let i = 0; i < e.length; i++) {
                    if (e[i].shadowRoot) coll(e[i].shadowRoot, out);
                  }
                } catch (x) {}
                return out;
              }
              return coll(document);
            },
          });
          const videos = [];
          (injected || []).forEach((r) => {
            if (r.result) videos.push(...r.result);
          });
          out.push({ tabId: t.id, title: t.title, url: t.url, videos });
        } catch (e) {}
      }
      reply(reqId, true, { tabs: out });
      return;
    }
    if (method === "domain.rules.get") {
      reply(reqId, true, { domains, rules, methods: METHODS });
      return;
    }
    if (method === "domain.rules.set") {
      domains = enabledDomains(p.domains);
      rules = p.rules && typeof p.rules === "object" ? p.rules : {};
      await chrome.storage.local.set({ domains, rules });
      reply(reqId, true, { domains, rules });
      pushTabs();
      return;
    }
    // 兼容旧协议
    if (method === "domain.list") {
      reply(reqId, true, { domains });
      return;
    }
    if (method === "domain.set") {
      domains = enabledDomains(p.domains);
      await chrome.storage.local.set({ domains });
      reply(reqId, true, { domains });
      pushTabs();
      return;
    }

    if (isVideoMethod(method)) {
      if (p.tabId === undefined || p.tabId === null)
        throw new Error("missing_tab_id");
      let tab;
      try {
        tab = await chrome.tabs.get(Number(p.tabId));
      } catch (e) {
        throw new Error("tab_not_found");
      }
      if (!tab || !tab.url || !/^https?:/i.test(tab.url))
        throw new Error("bad_tab");
      if (!domainEnabled(tab.url)) throw new Error("domain_disabled");
      if (!methodAllowed(rules, hostOf(tab.url), method))
        throw new Error("method_disabled");

      // 用 scripting.executeScript 遍历所有 frame，找到真正承载播放的 video
      // （画中画 / 全屏 / 可见面积最大 / 固有尺寸兜底），避免 content script 多 frame 响应竞争
      let resp = null;
      try {
        const injected = await chrome.scripting.executeScript({
          target: { tabId: tab.id, allFrames: true },
          world: "MAIN",
          func: videoCommandInFrame,
          args: [method, p],
        });
        // 优先取画中画/PiP 的结果，其次任意成功结果，最后取非 no_video 的错误
        const results = (injected || []).map((r) => r.result).filter(Boolean);
        resp =
          results.find((r) => r.ok && r.data && r.data.source === "docPip") ||
          results.find((r) => r.ok && r.data && r.data.pip) ||
          results.find((r) => r.ok) ||
          results.find((r) => r.error !== "no_video") ||
          results[0] ||
          null;
      } catch (e) {
        throw new Error("script_error: " + String((e && e.message) || e));
      }
      if (!resp) throw new Error("no_response");
      if (!resp.ok) throw new Error(resp.error || "failed");
      reply(reqId, true, resp.data || {});
      return;
    }

    throw new Error("unknown_method");
  } catch (e) {
    reply(reqId, false, null, String((e && e.message) || e));
  }
}

// ---------- 初始化 ----------

chrome.storage.local.get({ domains: [], rules: {} }, (r) => {
  domains = enabledDomains(r.domains);
  rules = r.rules && typeof r.rules === "object" ? r.rules : {};
});

// 选项页通过 runtime.sendMessage 请求方法清单（不经过 WebSocket）
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === "ui.getMethods") {
    sendResponse({ methods: METHODS });
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.domains) domains = enabledDomains(changes.domains.newValue);
  if (changes.rules) rules = changes.rules.newValue || {};
  pushTabs();
});

chrome.tabs.onUpdated.addListener((id, info) => {
  if (info.status === "complete" || info.title || info.url) {
    pushTabs();
    ensureConnected();
  }
});
chrome.tabs.onRemoved.addListener(() => {
  pushTabs();
  ensureConnected();
});
chrome.tabs.onActivated.addListener(() => {
  pushTabs();
  ensureConnected();
});

connect();
