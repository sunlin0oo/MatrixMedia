"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { build } = require("esbuild");

async function main() {
  const root = path.join(__dirname, "..");
  const outDir = path.join(root, "test/.cache");
  const bundlePath = path.join(outDir, "blbl-cover.cjs");
  fs.mkdirSync(outDir, { recursive: true });

  await build({
    entryPoints: [path.join(root, "src/main/services/upLoad/blbl.js")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: bundlePath,
  });

  const { clickBlblCoverAction, findBlblCoverEntry, handleBlblCover } = require(bundlePath);
  const newCoverEntry = { textContent: "" };
  const fakeDocument = {
    querySelector(selector) {
      assert.strictEqual(selector, ".cover-empty");
      return newCoverEntry;
    },
  };

  assert.strictEqual(findBlblCoverEntry(fakeDocument), newCoverEntry);

  const clicked = [];
  const controls = ["取消", "确认同步"].map((label) => ({
    offsetHeight: 32,
    textContent: label,
    classList: { contains: () => false },
    click: () => clicked.push(label),
  }));
  global.document = {
    querySelector: () => ({ offsetHeight: 100, querySelectorAll: () => controls }),
  };
  try {
    assert.strictEqual(clickBlblCoverAction(".videoup-confirm-modal", "确认"), false);
    assert.strictEqual(clickBlblCoverAction(".videoup-confirm-modal", "确认同步"), true);
    assert.deepStrictEqual(clicked, ["确认同步"]);
  } finally {
    delete global.document;
  }

  const actions = [];
  const page = {
    async evaluate(fn, selector, label) {
      if (label) {
        if (label === "确认同步" && !actions.includes("完成")) return false;
        actions.push(label);
        return true;
      }
      if (fn.name === "readBlblCover") {
        return actions.includes("确认同步") ? "uploaded.jpg" : "";
      }
      return selector ? actions.includes("确认同步") : true;
    },
    async waitForSelector(selector) {
      actions.push(selector);
      return { uploadFile: async (file) => actions.push(path.basename(file)) };
    },
    async waitForTimeout() {},
  };
  await handleBlblCover(page, "approved.png");
  assert.deepStrictEqual(actions, [
    ".cover-editor.bcc-dialog__wrap",
    '.cover-editor.bcc-dialog__wrap .cover-upload input[type="file"]',
    "approved.png",
    ".cover-editor.bcc-dialog__wrap canvas.lower-canvas",
    "完成",
    "确认同步",
  ]);
  console.log("test-blbl-cover passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
