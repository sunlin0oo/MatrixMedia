import path from "path";
import {
  readPageUrl,
  replyPublishFailure,
  replyPublishOutcome,
} from "./publishOutcome.js";
import {
  getCreativeStatementOption,
  resolveBlblCreativeStatementLabel,
} from "../../../shared/creativeStatement.js";
import {
  pollPageUntil,
  WAIT_SELECTOR_APPEAR_MS,
  WAIT_UPLOAD_PROCESSING_MS,
} from "./uploadTimeouts.js";
import {
  buildPlatformVideoText,
  normalizeVideoTags,
} from "../../../shared/videoMetadata.js";

const COVER_EDITOR = ".cover-editor.bcc-dialog__wrap";
const COVER_SYNC = ".videoup-confirm-modal.bcc-dialog__wrap";
const COVER_TIMEOUT_MS = 20_000;

export function findBlblCoverEntry(root = document) {
  return root.querySelector(".cover-empty");
}

function readBlblCover() {
  const cover = document.querySelector(".cover-main .cover-img");
  return cover?.querySelector("img")?.getAttribute("src") ||
    cover?.getAttribute("src") || cover?.getAttribute("style") || "";
}

export function clickBlblCoverAction(selector, label) {
  const dialog = document.querySelector(selector);
  if (!dialog?.offsetHeight) return false;
  const control = [...dialog.querySelectorAll("button, .button")]
    .find((e) => e.offsetHeight && !e.disabled && !e.classList.contains("disabled") &&
      e.textContent.trim() === label);
  if (!control) return false;
  control.click();
  return true;
}

export async function handleBlblCover(page, coverPath) {
  const originalCover = await page.evaluate(readBlblCover);
  if (!coverPath && originalCover) return;

  // 在隐藏窗口使用封面入口本身，避免坐标点击落到引导层上。
  const opened = await page.evaluate(() => {
    const entry = document.querySelector(".cover-main .cover-empty, .cover-main .cover-img");
    if (!entry) return false;
    entry.click();
    return true;
  });
  if (!opened) throw new Error("未找到哔哩哔哩封面设置入口");
  await page.waitForSelector(COVER_EDITOR, { visible: true, timeout: COVER_TIMEOUT_MS });

  if (coverPath) {
    const input = await page.waitForSelector(`${COVER_EDITOR} .cover-upload input[type="file"]`, {
      timeout: COVER_TIMEOUT_MS,
    });
    await input.uploadFile(path.resolve(coverPath));
  } else {
    const slider = await page.$(`${COVER_EDITOR} .vue-slider-dot-handle`);
    const box = slider && await slider.boundingBox();
    if (box) {
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 10, y, { steps: 5 });
      await page.mouse.up();
    }
  }

  await page.waitForSelector(`${COVER_EDITOR} canvas.lower-canvas`, {
    visible: true,
    timeout: COVER_TIMEOUT_MS,
  });
  const deadline = Date.now() + COVER_TIMEOUT_MS;
  let nextFinish = 0;
  while (Date.now() < deadline) {
    const finished = await page.evaluate((selector) => !document.querySelector(selector)?.offsetHeight, COVER_EDITOR);
    if (finished) {
      const current = await page.evaluate(readBlblCover);
      if (current && (!coverPath || current !== originalCover)) return;
    } else if (await page.evaluate(clickBlblCoverAction, COVER_SYNC, "确认同步")) {
      console.log("[blbl] 已同步个人空间封面");
      nextFinish = Date.now() + 800;
    } else if (Date.now() >= nextFinish) {
      await page.evaluate(clickBlblCoverAction, COVER_EDITOR, "完成");
      nextFinish = Date.now() + 1800;
    }
    await page.waitForTimeout(400);
  }
  throw new Error("哔哩哔哩未确认保存封面");
}

async function selectBlblCreativeStatement(page, data) {
  const value = data.data && data.data.creativeStatement;
  console.log("[blbl] creativeStatement 值 =", value);
  // 注意：「无标注」对应 B 站「内容无需标注」，也必须主动点选，不能跳过
  const opt = getCreativeStatementOption(value);
  const label = resolveBlblCreativeStatementLabel(value);
  console.log(
    "[blbl] 准备选择创作声明:",
    label,
    "optionalAuth=",
    !!opt.optionalAuth
  );

  const trigger = ".statement-content .bcc-select-input-wrap input";
  await page.waitForSelector(trigger, { visible: true, timeout: COVER_TIMEOUT_MS });
  await page.$eval(trigger, (input) => input.click());
  await page.waitForSelector(".statement-content .bcc-select-list-wrap", {
    visible: true,
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });

  const picked = await page.evaluate(
    (text, isAuthOption) => {
      if (isAuthOption) {
        const auth = document.querySelector(
          ".statement-content .auth-content .option-text"
        );
        if (auth && auth.textContent.trim() === text) {
          auth.closest(".auth-content")?.click();
          return true;
        }
        return false;
      }
      const option = [...document.querySelectorAll(".statement-content li.bcc-option")]
        .find((e) => e.offsetHeight && e.textContent.trim() === text);
      if (!option) return false;
      option.click();
      return true;
    },
    label,
    !!opt.optionalAuth
  );

  if (!picked) {
    throw new Error(`未找到哔哩哔哩创作声明选项: ${label}`);
  }
  if (!opt.optionalAuth && await page.$eval(trigger, (input) => input.value) !== label) {
    throw new Error("哔哩哔哩创作声明未写入");
  }
}

export default async function (page, data, window, event) {
  const isDraftMode =
    data.publishMode === "draft" || data.publishToDraft === true;
  const text = buildPlatformVideoText("哔哩哔哩", data.data);

  try {
    const upload = await page.waitForSelector('.bcc-upload input[type="file"]', {
      timeout: WAIT_SELECTOR_APPEAR_MS,
    });
    await upload.uploadFile(path.resolve(data.filePath));
    await pollPageUntil(
      page,
      () => !!document.querySelector(".file-item-content-status .success"),
      WAIT_UPLOAD_PROCESSING_MS,
      1000,
      "等待哔哩哔哩视频上传完成超时"
    );
    await handleBlblCover(page, data.data.coverPath);

    // 先让上传和分区初始化结束，再填写可能被重置的字段。
    const category = await page.$(".video-human-type .select-container");
    if (category) {
      await category.evaluate((field) => field.click());
      const option = await page.$('.human-type-list div[title="影视"]');
      if (option) await option.evaluate((field) => field.click());
      else await category.evaluate((field) => field.click());
    }
    const titleSelector = 'input[placeholder="请输入稿件标题"]';
    await page.$eval(titleSelector, (field) => { field.focus(); field.select(); });
    await page.keyboard.sendCharacter(text.title);
    const descriptionSelector = ".desc-container .ql-editor";
    await page.$eval(descriptionSelector, (editor) => {
      editor.focus();
      editor.ownerDocument.getSelection().selectAllChildren(editor);
    });
    await page.keyboard.press("Backspace");
    if (text.description) await page.keyboard.sendCharacter(text.description);

    const tags = [...new Set(normalizeVideoTags(data.data.tags))];
    if (tags.length) {
      for (let remaining = 10; remaining > 0; remaining -= 1) {
        const point = await page.evaluate((expected) => {
          const chip = [...document.querySelectorAll(".tag-pre-wrp .label-item-v2-container")]
            .find((item) => !expected.includes(item.textContent.trim()));
          const remove = chip?.querySelector(".close");
          if (!remove) return null;
          remove.scrollIntoView({ block: "center" });
          const box = remove.getBoundingClientRect();
          return [box.x + box.width / 2, box.y + box.height / 2];
        }, tags);
        if (!point) break;
        await page.mouse.click(...point);
        await page.waitForTimeout(150);
      }
      for (const tag of tags) {
        const present = await page.evaluate((expected) =>
          [...document.querySelectorAll(".tag-pre-wrp .label-item-v2-content")]
            .some((item) => item.textContent.trim() === expected), tag);
        if (present) continue;
        await page.$eval('.tag-container input[placeholder*="创建标签"]', (field) => {
          field.focus();
          field.select();
        });
        await page.keyboard.sendCharacter(tag);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(300);
      }
    }
    await selectBlblCreativeStatement(page, data);

    const fields = await page.evaluate((titleField, descField) => {
      const editor = document.querySelector(descField);
      return {
        title: document.querySelector(titleField)?.value,
        description: [...editor.children].map((block) => block.textContent).join("\n"),
        tags: [...document.querySelectorAll(".tag-pre-wrp .label-item-v2-content")]
          .map((item) => item.textContent.trim()),
      };
    }, titleSelector, descriptionSelector);
    const tagsMatch = !tags.length ||
      (fields.tags.length === tags.length && tags.every((tag) => fields.tags.includes(tag)));
    const mismatches = [
      fields.title !== text.title && "标题",
      fields.description.replace(/\u00a0/g, " ").trim() !== text.description.trim() && "简介",
      !tagsMatch && "标签",
    ].filter(Boolean);
    if (mismatches.length) {
      throw new Error(`哔哩哔哩以下字段与待投稿稿件不一致：${mismatches.join("、")}`);
    }
    const action = isDraftMode ? ".submit-draft" : ".submit-container .submit-add";
    await page.waitForSelector(action, { visible: true, timeout: COVER_TIMEOUT_MS });
    const urlBefore = readPageUrl(page);
    await page.$eval(action, (button) => {
      if (button.disabled || button.classList.contains("disabled")) {
        throw new Error("哔哩哔哩投稿按钮不可用");
      }
      button.click();
    });
    await replyPublishOutcome({
      page,
      data,
      window,
      event,
      urlBefore,
      isDraftMode,
      successMessage: isDraftMode ? "保存草稿成功" : "上传成功",
    });
  } catch (e) {
    // 失败瞬间截图留证（登录过期 / 风控弹窗 / 元素改版都能一眼看出）
    const detail = (e && e.message) || String(e);
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: detail.length > 200 ? `${detail.slice(0, 200)}…` : detail,
      closeWindow: true,
    });
    console.error("❌ 发布失败", e);
  }
}
