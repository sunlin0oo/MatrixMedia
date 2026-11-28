import path from "path";
import { normalizeVideoMetadata } from "../../../shared/videoMetadata.js";
import { skipCloseConfirmation } from "./closeWindow.js";

const TITLE = 'input[placeholder="填写标题会有更多赞哦"]';
const EDITOR = '.tiptap.ProseMirror[contenteditable="true"]';
const SAVE = "暂存离开";

async function clickText(page, pattern) {
  const handle = await page.waitForFunction(source => {
    const re = new RegExp(source);
    return Array.from(document.querySelectorAll("button, div, span")).find(node =>
      node.getClientRects().length && re.test(node.innerText.trim()) &&
      !Array.from(node.children).some(child => re.test((child.innerText || "").trim()))
    );
  }, { timeout: 15000 }, pattern);
  try {
    await handle.asElement().click();
  } finally {
    await handle.dispose();
  }
}

async function showDrafts(page, kind) {
  await clickText(page, "^草稿箱\\s*\\(\\s*\\d+\\s*\\)$");
  await clickText(page, kind === "image" ? "^图文笔记\\s*\\(\\s*\\d+\\s*\\)$" : "^视频笔记\\s*\\(\\s*\\d+\\s*\\)$");
  await page.waitForFunction(() => Array.from(document.querySelectorAll(".draft-item")).some(row => row.getClientRects().length) ||
    document.body.innerText.includes("暂无草稿"), { timeout: 15000 });
}

function matchingDrafts(page, title) {
  return page.evaluate(expected => Array.from(document.querySelectorAll(".draft-item")).filter(row =>
    row.getClientRects().length && row.innerText.split("\n").some(line => line.trim() === expected)
  ).length, title);
}

async function clickSave(page) {
  const cdp = await page.target().createCDPSession();
  try {
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    const matches = nodes.filter(node => !node.ignored && node.role?.value === "button" &&
      node.name?.value === SAVE && node.backendDOMNodeId);
    if (matches.length !== 1) throw new Error("无法唯一定位小红书「暂存离开」按钮");
    const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: matches[0].backendDOMNodeId });
    await cdp.send("DOM.scrollIntoViewIfNeeded", { objectId: object.objectId });
    const { result } = await cdp.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: "function(label) { const rect = this.getBoundingClientRect(); const x = rect.x + rect.width / 2; const y = rect.y + rect.height / 2; const root = this.getRootNode(); const hit = root.elementFromPoint(x, y); if (!this.isConnected || this.innerText.trim() !== label || this.disabled || this.getAttribute('aria-disabled') === 'true' || !rect.width || !rect.height || !this.contains(hit) || (root.host && document.elementFromPoint(x, y) !== root.host)) return null; return [x, y]; }",
      arguments: [{ value: SAVE }],
      returnByValue: true,
    });
    if (!Array.isArray(result.value)) throw new Error("小红书「暂存离开」按钮不可用");
    await page.mouse.click(...result.value);
  } finally {
    await cdp.detach();
  }
}

async function fill(page, selector, value) {
  await page.waitForSelector(selector, { visible: true, timeout: 12000 });
  await page.click(selector);
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  await page.keyboard.down(modifier);
  try {
    await page.keyboard.press("a");
  } finally {
    await page.keyboard.up(modifier);
  }
  await page.keyboard.press("Backspace");
  for (const [index, line] of value.split("\n").entries()) {
    if (index) await page.keyboard.press("Enter");
    if (line) await page.keyboard.sendCharacter(line);
  }
}

export async function saveXhsDraft(page, data, window, event) {
  const images = data.xhsImages || [];
  const kind = images.length ? "image" : "video";
  const { title, description } = normalizeVideoMetadata(data.data, "小红书");
  if (!title || title.length > 20 || description.length > 1000) {
    throw new Error("小红书草稿需要 1 至 20 字标题，正文至多 1000 字");
  }
  const files = images.length ? images : [path.resolve(data.filePath)];
  await showDrafts(page, kind);
  if (await matchingDrafts(page, title)) {
    throw new Error("矩媒的小红书草稿箱已有同名稿，请核对已有稿件");
  }
  await page.goto(data.url, { waitUntil: "domcontentloaded", timeout: 30000 });
  const upload = await page.waitForSelector('input[type="file"]', { timeout: 15000 });
  await upload.uploadFile(...files);
  await page.waitForFunction(({ kind, count }) => {
    const text = document.body.innerText;
    return kind === "image"
      ? new RegExp("(?:^|\\s)" + count + "\\s*/\\s*18(?:\\s|$)").test(text)
      : text.includes("重新上传");
  }, { timeout: 120000 }, { kind, count: files.length });
  await fill(page, EDITOR, description);
  await fill(page, TITLE, title);
  await page.click(EDITOR);
  await page.waitForFunction(({ titleSelector, editorSelector, title, description, kind }) => {
    const clean = value => value.trim().replace(/\s+/g, " ");
    return document.querySelector(titleSelector)?.value === title &&
      clean(document.querySelector(editorSelector)?.innerText || "") === clean(description) &&
      (kind === "image"
        ? document.body.innerText.split("\n").some(line => line.trim() === title)
        : Array.from(document.querySelectorAll(".user-desc-wrapper2 span"))
          .some(node => node.innerText.trim().startsWith(title)));
  }, { timeout: 15000 }, { titleSelector: TITLE, editorSelector: EDITOR, title, description, kind });
  try {
    await clickSave(page);
    await showDrafts(page, kind);
    if (await matchingDrafts(page, title) !== 1) throw new Error("保存后未找到唯一同名草稿");
  } catch (error) {
    event.reply("puppeteerFile-done", {
      taskId: data.taskId, status: true, publishMode: "draft", draftVerified: false,
      needsAttention: true, outcome: "draft_unverified",
      message: "小红书暂存未核实，请在矩媒草稿箱回查：" + error.message,
    });
    return;
  }
  event.reply("puppeteerFile-done", {
    taskId: data.taskId, status: true, publishMode: "draft", draftVerified: true,
    message: "已在矩媒使用的创作者草稿箱核实暂存",
  });
  skipCloseConfirmation(window);
  if (window && !window.isDestroyed()) window.close();
}
