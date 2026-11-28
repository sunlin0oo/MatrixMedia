"use strict";

require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const puppeteer = require("puppeteer-core");
const { saveXhsDraft } = require("../src/main/services/upLoad/xhsDraft");

const html = '<body style="padding: 24px"><main></main><script>(' + function fixture() {
  const kind = new URL(location.href).searchParams.get("target");
  const main = document.querySelector("main");
  const composer = () => {
    const drafts = JSON.parse(localStorage.getItem(kind) || "[]");
    main.innerHTML = '<button id="drafts">草稿箱 (' + drafts.length + ')</button><input type="file" multiple>';
    document.querySelector("#drafts").onclick = () => {
      main.insertAdjacentHTML("beforeend", '<section><button id="kind">' +
        (kind === "image" ? "图文笔记" : "视频笔记") + " (" + drafts.length + ")</button><div id='rows'></div></section>");
      document.querySelector("#kind").onclick = () => {
        const rows = document.querySelector("#rows");
        rows.textContent = drafts.length ? "" : "暂无草稿";
        for (const title of drafts) {
          const row = document.createElement("div");
          row.className = "draft-item";
          row.textContent = title;
          rows.append(row);
        }
      };
    };
    main.querySelector("input").onchange = event => {
      const count = event.target.files.length;
      main.innerHTML = '<p>' + (kind === "image" ? count + " / 18" : "重新上传") +
        '</p><input placeholder="填写标题会有更多赞哦"><div class="tiptap ProseMirror" contenteditable="true" style="min-height: 32px"></div>' +
        '<div class="user-desc-wrapper2"><span></span></div><div id="actions"></div>';
      const title = main.querySelector("input");
      title.oninput = () => { main.querySelector("span").textContent = title.value; };
      const host = main.querySelector("#actions").attachShadow({ mode: "closed" });
      host.innerHTML = "<button>暂存离开</button><button>发布</button>";
      host.lastElementChild.onclick = () => { localStorage.setItem("published", "yes"); };
      host.firstElementChild.onclick = () => {
        localStorage.setItem(kind, JSON.stringify([...drafts, title.value]));
        composer();
      };
    };
  };
  composer();
}.toString() + ')();</script></body>';

async function verify() {
  const executablePath = process.env.MATRIX_TEST_CHROME;
  assert.ok(executablePath, "Set MATRIX_TEST_CHROME to a local Chromium or Chrome executable");
  const browser = await puppeteer.launch({ executablePath, headless: "new" });
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "matrix-xhs-draft-"));
  try {
    const images = ["01.png", "02.png"].map(name => path.join(temporary, name));
    const video = path.join(temporary, "video.mp4");
    for (const file of [...images, video]) fs.writeFileSync(file, "fixture");
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on("request", request => {
      if (request.url().startsWith("https://xhs-draft.test/")) request.respond({ contentType: "text/html; charset=utf-8", body: html });
      else request.abort();
    });
    for (const kind of ["image", "video"]) {
      const url = "https://xhs-draft.test/publish?target=" + kind;
      await page.goto(url);
      const data = { url, taskId: kind, filePath: video, xhsImages: kind === "image" ? images : [],
        data: { title: "草稿测试", description: "正文第一行\n\n第二行" } };
      const receipts = [];
      const event = { reply: (_, receipt) => receipts.push(receipt) };
      await saveXhsDraft(page, data, null, event);
      assert.equal(receipts.length, 1);
      assert.equal(receipts[0].draftVerified, true, receipts[0].message);
      assert.equal(await page.evaluate(() => localStorage.getItem("published")), null);
      await page.goto(url);
      await assert.rejects(() => saveXhsDraft(page, data, null, event), /已有同名稿/);
    }
  } finally {
    await browser.close();
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

verify().then(() => console.log("Xiaohongshu image and video drafts verified")).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
