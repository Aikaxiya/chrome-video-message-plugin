// 通用消息封装插件 - 选项页逻辑
// 域名白名单 + 每个域名的方法启用/禁用（子域名自动包含）
"use strict";

let domains = [];
let rules = {};
let methods = [];

const $ = (id) => document.getElementById(id);
const chipsEl = $("chips");
const inputEl = $("input");
const statusEl = $("status");

function status(text, isError) {
  statusEl.textContent = text || "";
  statusEl.style.color = isError ? "#c0392b" : "#2e7d32";
}

function render() {
  chipsEl.innerHTML = "";
  if (!domains.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "还没有添加网站。添加后，子域名会自动包含。";
    chipsEl.appendChild(empty);
    return;
  }

  domains.forEach((host) => {
    const item = document.createElement("div");
    item.className = "domain-item";

    const head = document.createElement("div");
    head.className = "domain-head";
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = host;
    const toggle = document.createElement("button");
    toggle.className = "mini";
    toggle.textContent = "方法 ▾";
    head.appendChild(chip);
    head.appendChild(toggle);
    item.appendChild(head);

    const panel = document.createElement("div");
    panel.className = "method-panel hidden";
    methods.forEach((m) => {
      const row = document.createElement("label");
      row.className = "method-row";
      row.title = m.desc || "";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = rules[host]?.[m.name] !== false;
      cb.addEventListener("change", () => {
        if (!rules[host]) rules[host] = {};
        rules[host][m.name] = cb.checked;
        save(false);
      });
      const span = document.createElement("span");
      span.textContent = `${m.label}  ·  ${m.name}`;
      row.appendChild(cb);
      row.appendChild(span);
      panel.appendChild(row);
    });
    item.appendChild(panel);

    toggle.addEventListener("click", () => {
      panel.classList.toggle("hidden");
      toggle.textContent = panel.classList.contains("hidden") ? "方法 ▾" : "方法 ▴";
    });

    const del = document.createElement("button");
    del.className = "del";
    del.textContent = "×";
    del.title = "移除该网站";
    del.addEventListener("click", () => {
      domains = domains.filter((d) => d !== host);
      delete rules[host];
      save(true);
    });
    head.appendChild(del);

    chipsEl.appendChild(item);
  });
}

function normalize(input) {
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

function addDomain(raw) {
  const host = normalize(raw);
  if (!host) {
    status("请输入有效的域名", true);
    return;
  }
  if (domains.includes(host)) {
    status("该网站已存在", true);
    return;
  }
  domains.push(host);
  inputEl.value = "";
  save(true);
}

async function save(showStatus) {
  await chrome.storage.local.set({ domains, rules });
  render();
  if (showStatus) {
    status("已保存");
    setTimeout(() => status(""), 1600);
  }
}

$("add").addEventListener("click", () => addDomain(inputEl.value));
inputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter") addDomain(inputEl.value);
});

$("addCurrent").addEventListener("click", async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url) {
      status("当前标签页没有可用网址", true);
      return;
    }
    addDomain(tab.url);
  } catch (e) {
    status("无法读取当前网站", true);
  }
});

$("save").addEventListener("click", () => save(true));

// 初始化：从 storage 读取，并请求 background 返回方法清单
chrome.storage.local.get({ domains: [], rules: {} }, (r) => {
  domains = (r.domains || []).map(normalize).filter(Boolean);
  rules = r.rules && typeof r.rules === "object" ? r.rules : {};
  render();
});

chrome.runtime.sendMessage({ type: "ui.getMethods" }, (resp) => {
  if (resp && Array.isArray(resp.methods)) {
    methods = resp.methods;
    render();
  }
});
