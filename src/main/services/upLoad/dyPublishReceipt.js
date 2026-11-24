const CREATE_WORK_PATH = /^\/web\/api\/media\/aweme\/create(?:_v2)?\/?$/;

// 监听发布按钮实际触发的建稿回包。上传、预审和发布资格检查不生成作品。
export function watchDyPublishReceipt(page) {
  let verdict;

  async function onResponse(response) {
    try {
      if (verdict?.ok || response.request().method() !== "POST") return;
      const url = new URL(response.url());
      if (url.origin !== "https://creator.douyin.com" || !CREATE_WORK_PATH.test(url.pathname)) return;

      if (!response.ok()) {
        verdict ??= { ok: false, signal: "dy_create_rejected", blockHint: `HTTP ${response.status()}` };
        return;
      }

      const body = await response.json();
      const code = body?.status_code ?? body?.base_resp?.status_code;
      if (code == null) return;
      if (code !== 0 && code !== "0") {
        const message = String(body.status_msg || body.base_resp?.status_msg || "").trim().slice(0, 160);
        verdict ??= { ok: false, signal: "dy_create_rejected", blockHint: message || `状态码 ${code}` };
        return;
      }

      const result = body.data ?? body;
      const id = result.aweme_id ?? result.item_id ?? result.aweme?.aweme_id;
      const workId = typeof id === "string" || Number.isSafeInteger(id) ? String(id) : "";
      if (/^[1-9]\d*$/.test(workId)) {
        verdict = { ok: true, signal: "dy_work_created", workId };
      }
    } catch (_) {
      // 页面被关闭或回包无法读取时，保留待核对状态。
    }
  }

  page.on("response", onResponse);
  return {
    read: () => verdict,
    dispose: () => page.off("response", onResponse),
  };
}
