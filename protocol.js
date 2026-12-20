// 通用消息封装插件 - 统一协议定义（background 与 options 共用）
// 所有消息都是 UTF-8 JSON：{ v: 1, type: "...", ... }
"use strict";

const PROTOCOL_VERSION = 1;
const WS_URL = "ws://127.0.0.1:17890";

// 可被本地应用调用的方法清单（options UI 按此渲染每个域名的方法开关）
const METHODS = [
  { name: "video.toggle", label: "播放 / 暂停", desc: "切换当前视频播放状态" },
  { name: "video.play", label: "播放", desc: "开始播放" },
  { name: "video.pause", label: "暂停", desc: "暂停播放" },
  { name: "video.seek", label: "快进 / 快退", desc: "按 delta 秒跳转" },
  { name: "video.state", label: "读取状态", desc: "读取播放状态与进度" },
  { name: "video.diagnose", label: "诊断", desc: "诊断所有标签页的 video 与 PiP 状态" },
];

const METHOD_NAMES = METHODS.map((m) => m.name);

function normalizeHost(input) {
  let s = String(input || "").trim().toLowerCase();
  if (!s) return "";
  try {
    if (s.includes("://")) s = new URL(s).hostname;
    else s = s.split("/")[0].split("?")[0].split("#")[0].split(":")[0];
  } catch (e) {
    return "";
  }
  return s.replace(/^www\./, "");
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch (e) {
    return "";
  }
}

// 子域名自动包含：bilibili.com 匹配 www.bilibili.com / live.bilibili.com
function domainMatch(host, rule) {
  if (!host || !rule) return false;
  return host === rule || host.endsWith("." + rule);
}

function enabledDomains(domains) {
  return (domains || []).map(normalizeHost).filter(Boolean);
}

// 规则结构：{ host: { "video.toggle": true, "video.seek": false, ... } }
// 未配置的域名/方法默认允许（只要域名在白名单里）
function methodAllowed(rules, host, method) {
  if (!host) return false;
  // 取最具体的匹配规则（最长域名）
  let best = null;
  for (const domain of Object.keys(rules || {})) {
    if (domainMatch(host, normalizeHost(domain))) {
      if (!best || domain.length > best.length) best = domain;
    }
  }
  if (!best) return true;
  const r = rules[best] || {};
  return r[method] !== false;
}

function makeResult(reqId, ok, data, error) {
  const msg = { v: PROTOCOL_VERSION, type: "result", reqId, ok };
  if (ok) msg.data = data || {};
  else msg.error = error || "failed";
  return msg;
}

function isCmd(msg) {
  return !!msg && msg.v === PROTOCOL_VERSION && msg.type === "cmd";
}
