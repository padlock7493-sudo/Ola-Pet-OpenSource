import { renderAnnualCard, titleTiers } from "./title-card.js";

const api = window.petDesktop;
const closeButton = document.getElementById("closeButton");
const previewStage = document.getElementById("previewStage");
const loadingText = document.getElementById("loadingText");
const sharePreview = document.getElementById("sharePreview");
const shareFeedback = document.getElementById("shareFeedback");
const copyButton = document.getElementById("copyButton");
const saveButton = document.getElementById("saveButton");
const rulesButton = document.getElementById("rulesButton");
const rulesDialog = document.getElementById("rulesDialog");

let shareDataUrl = "";

async function closeWindow() {
  await api.share.closePreview();
}

function setFeedback(message) {
  shareFeedback.textContent = message;
}

function showTitleRules(total) {
  const threshold = (value) => value >= 100_000_000
    ? `${value / 100_000_000} 亿`
    : `${new Intl.NumberFormat("zh-CN").format(value / 10_000)} 万`;
  const current = total === null ? -1 : titleTiers.findLastIndex(([minimum]) => total >= minimum);
  const body = document.getElementById("rulesTiers");
  titleTiers.forEach(([minimum, title], index) => {
    const maximum = titleTiers[index + 1]?.[0];
    const row = body.insertRow();
    row.insertCell().textContent = title;
    row.insertCell().textContent = minimum === 0
      ? `低于 ${threshold(maximum)}`
      : maximum === undefined
        ? `${threshold(minimum)}及以上`
        : `${threshold(minimum)} 至不足 ${threshold(maximum)}`;
    if (index === current) {
      row.setAttribute("aria-current", "true");
      const badge = document.createElement("span");
      badge.className = "current-tier";
      badge.textContent = "当前";
      row.cells[0].append(badge);
    }
  });
  rulesButton.hidden = false;
}

async function boot() {
  document.body.classList.add("title-share");
  closeButton.before(document.getElementById("shareActions"));
  shareDataUrl = await api.share.getPreview();
  if (shareDataUrl) {
    document.body.classList.add("stats-share");
  } else {
    document.querySelector("h1").textContent = "年度总结";
    loadingText.textContent = "正在查询年度用量…";
    const annual = await api.share.getAnnualDetails();
    if (!annual) throw new Error("年度用量不可用");
    if (annual.tokenSource === "account") {
      document.querySelector("#rulesDialog th:last-child").textContent = "账号累计 Token";
    }
    showTitleRules(annual.totalTokens);
    await document.fonts.ready;
    const card = renderAnnualCard(annual);
    shareDataUrl = card.dataUrl;
    sharePreview.alt = card.description;
  }
  if (!shareDataUrl.startsWith("data:image/png;base64,")) {
    throw new Error("分享图数据不可用");
  }

  await new Promise((resolve, reject) => {
    sharePreview.addEventListener("load", resolve, { once: true });
    sharePreview.addEventListener("error", reject, { once: true });
    sharePreview.src = shareDataUrl;
  });

  loadingText.hidden = true;
  sharePreview.hidden = false;
  previewStage.setAttribute("aria-busy", "false");
  copyButton.disabled = false;
  saveButton.disabled = false;
}

closeButton.addEventListener("click", closeWindow);
rulesButton.addEventListener("click", () => rulesDialog.showModal());

copyButton.addEventListener("click", async () => {
  copyButton.disabled = true;
  try {
    const copied = await api.share.copyCard(shareDataUrl);
    setFeedback(copied ? "已复制" : "复制失败");
  } catch {
    setFeedback("复制失败，请重试");
  } finally {
    copyButton.disabled = false;
  }
});

saveButton.addEventListener("click", async () => {
  saveButton.disabled = true;
  try {
    const saved = await api.share.saveCard(shareDataUrl);
    setFeedback(saved ? "已保存" : "");
  } catch {
    setFeedback("保存失败，请重试");
  } finally {
    saveButton.disabled = false;
  }
});

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !rulesDialog.open) {
    event.preventDefault();
    void closeWindow();
  }
});

boot().catch((error) => {
  console.error(error);
  loadingText.textContent = "分享图载入失败";
  previewStage.setAttribute("aria-busy", "false");
});
