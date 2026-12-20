// 视频控制栏桥接 - 页面内容脚本
// 只响应 background 转发来的 video.* 命令，不主动做任何事。
// 修复画中画（PiP）：优先 document.pictureInPictureElement，其次按可见面积排序，
// 面积为 0 时用 videoWidth/Height 兜底；同时递归 shadow DOM。

(function () {
  "use strict";

  // 递归收集所有 video（含 shadow DOM）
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

  function score(v) {
    const area = (v.clientWidth || 0) * (v.clientHeight || 0);
    if (area > 0) return area;
    // 画中画时原 video 的 clientWidth/Height 可能为 0，用视频固有尺寸兜底
    return ((v.videoWidth || 0) * (v.videoHeight || 0)) / 1000;
  }

  function findVideo() {
    // 1. 画中画元素优先（各浏览器前缀）
    const pip =
      document.pictureInPictureElement ||
      document.webkitPictureInPictureElement ||
      document.mozPictureInPictureElement;
    if (pip && pip.tagName && pip.tagName.toLowerCase() === "video") return pip;

    // 2. 全屏元素次之
    const fs = document.fullscreenElement || document.webkitFullscreenElement;
    if (fs && fs.tagName && fs.tagName.toLowerCase() === "video") return fs;

    // 3. 按可见面积排序取最大
    const vids = collectVideos(document);
    if (!vids.length) return null;
    vids.sort((a, b) => score(b) - score(a));
    return vids[0];
  }

  function stateOf(v) {
    if (!v) return "none";
    return v.paused ? "paused" : "playing";
  }

  function snapshot(v) {
    return {
      state: stateOf(v),
      currentTime: v.currentTime || 0,
      duration: isFinite(v.duration) ? v.duration : 0,
      pip: !!(
        document.pictureInPictureElement ||
        document.webkitPictureInPictureElement ||
        document.mozPictureInPictureElement
      ),
    };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== "video.cmd") return;
    const v = findVideo();
    if (!v) {
      sendResponse({ ok: false, error: "no_video" });
      return;
    }
    try {
      const p = msg.params || {};
      switch (msg.method) {
        case "video.toggle":
          if (v.paused) v.play();
          else v.pause();
          break;
        case "video.play":
          v.play();
          break;
        case "video.pause":
          v.pause();
          break;
        case "video.seek": {
          const delta = Number(p.delta || 0);
          let t = v.currentTime + delta;
          if (t < 0) t = 0;
          if (isFinite(v.duration) && v.duration > 0 && t > v.duration) t = v.duration;
          v.currentTime = t;
          break;
        }
        case "video.state":
          break;
        default:
          sendResponse({ ok: false, error: "unknown_method" });
          return;
      }
      sendResponse({ ok: true, data: snapshot(v) });
    } catch (e) {
      sendResponse({ ok: false, error: String((e && e.message) || e) });
    }
  });
})();
