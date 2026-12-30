import { startPanelDecorationAnimations } from "./panel-animations.js";
import { renderDailyCard } from "./daily-card.js";

const api = window.petDesktop;
const avatarButton = document.getElementById("avatarButton");
const avatarImage = document.getElementById("avatarImage");
const avatarDefault = document.getElementById("avatarDefault");
const avatarFallback = document.getElementById("avatarFallback");
const ownerName = document.getElementById("ownerName");
const petName = document.getElementById("petName");
const connectionDot = document.getElementById("connectionDot");
const connectionText = document.getElementById("connectionText");
const activityText = document.getElementById("activityText");
const levelValue = document.getElementById("levelValue");
const xpText = document.getElementById("xpText");
const levelProgress = document.getElementById("levelProgress");
const levelProgressFill = document.getElementById("levelProgressFill");
const growthRank = document.getElementById("growthRank");
const todayTokens = document.getElementById("todayTokens");
const totalTokens = document.getElementById("totalTokens");
const completedTasks = document.getElementById("completedTasks");
const reconnectButton = document.getElementById("reconnectButton");
const shareButton = document.getElementById("shareButton");
const profileDialog = document.getElementById("profileDialog");
const chooseAvatarButton = document.getElementById("chooseAvatarButton");
const resetAvatarButton = document.getElementById("resetAvatarButton");
const profileCloseButton = document.getElementById("profileCloseButton");
const profileError = document.getElementById("profileError");
const profileSaveStatus = document.getElementById("profileSaveStatus");

const connectionLabels = {
  not_running: "未检测到 Codex",
  connection_failed: "读取失败",
  connected: "监控中"
};

const activityLabels = {
  idle: "空闲",
  thinking: "正在思考",
  working: "正在工作",
  waiting: "等待处理",
  completed: "已完成",
  failed: "失败"
};

let snapshot = null;
let profileSaveInFlight = null;

function formatTokens(value, account = false) {
  if (!Number.isFinite(value)) {
    return "暂不可用";
  }
  if (account && value >= 100_000_000) {
    return `${Number((value / 100_000_000).toFixed(2))}亿`;
  }
  if (value >= 1_000_000_000) {
    return `${(value / 1_000_000_000).toFixed(value >= 10_000_000_000 ? 0 : 1)}B`;
  }
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}K`;
  }
  return new Intl.NumberFormat("zh-CN").format(value);
}

function exactTokens(value) {
  return Number.isFinite(value)
    ? new Intl.NumberFormat("zh-CN").format(value)
    : "暂不可用";
}

function rankLabel(rank) {
  const parts = [];
  if (rank.suns > 0) {
    parts.push(`${rank.suns}个太阳`);
  }
  if (rank.moons > 0) {
    parts.push(`${rank.moons}个月亮`);
  }
  if (rank.stars > 0) {
    parts.push(`${rank.stars}颗星星`);
  }
  return parts.length > 0 ? parts.join("、") : "等待点亮第一颗星星";
}

function appendFilledRankIcon(kind) {
  const icon = document.createElement("img");
  icon.className = `rank-icon rank-${kind}`;
  icon.src = `./assets/icons/${kind}-filled.svg`;
  icon.alt = "";
  icon.draggable = false;
  icon.setAttribute("aria-hidden", "true");
  growthRank.append(icon);
}

function appendRankGroup(kind, count) {
  if (count <= 0) {
    return;
  }

  if (kind !== "sun" || count <= 3) {
    for (let index = 0; index < count; index += 1) {
      appendFilledRankIcon(kind);
    }
    return;
  }

  appendFilledRankIcon(kind);
  const countLabel = document.createElement("span");
  countLabel.className = "rank-count";
  countLabel.textContent = `×${count}`;
  countLabel.setAttribute("aria-hidden", "true");
  growthRank.append(countLabel);
}

function renderGrowthRank(rank, level, totalXp) {
  growthRank.replaceChildren();
  appendRankGroup("sun", rank.suns);
  appendRankGroup("moon", rank.moons);
  appendRankGroup("star", rank.stars);

  for (let index = 0; index < rank.emptyStars; index += 1) {
    const emptyStar = document.createElement("img");
    emptyStar.className = "rank-star-empty";
    emptyStar.src = "./assets/icons/star.svg";
    emptyStar.alt = "";
    emptyStar.draggable = false;
    emptyStar.setAttribute("aria-hidden", "true");
    growthRank.append(emptyStar);
  }

  const label = `成长徽章：${rankLabel(rank)}`;
  growthRank.setAttribute("aria-label", label);
  growthRank.title = `Lv.${level} · ${rankLabel(rank)} · 累计 ${totalXp} 分`;
}

function profileNameUnits(value) {
  return [...value].reduce(
    (total, character) => total + (/\p{Script=Han}/u.test(character) ? 2 : 1),
    0
  );
}

function renderProfileName(element, value) {
  if (element.dataset.dirty !== "true") {
    element.value = value;
    element.dataset.savedValue = value;
  }
  const characters = [...element.value];
  element.classList.toggle(
    "is-condensed",
    profileNameUnits(element.value) > 6 &&
      characters.some((character) => !/\p{Script=Han}/u.test(character))
  );
}

function clearProfileInputError(input) {
  input.setCustomValidity("");
  input.removeAttribute("aria-invalid");
  input.removeAttribute("title");
}

function restoreProfileInput(input) {
  input.value = input.dataset.savedValue || "";
  input.dataset.dirty = "false";
  clearProfileInputError(input);
  renderProfileName(input, input.value);
}

const profileInputs = [ownerName, petName];
const isDirty = (input) => input.dataset.dirty === "true";

// Blur and Share can request the same save. Wait for the in-flight write
// before deciding if a newer edit still needs to be submitted.
async function saveInlineProfile() {
  while (profileSaveInFlight) {
    await profileSaveInFlight;
    if (profileInputs.some(input => input.hasAttribute("aria-invalid"))) return;
  }
  if (!snapshot || !profileInputs.some(isDirty)) return;
  profileSaveInFlight = persistProfile().finally(() => { profileSaveInFlight = null; });
  await profileSaveInFlight;
}

async function persistProfile() {
  const submitted = {
    ownerName: ownerName.value.trim(),
    petName: petName.value.trim()
  };
  profileInputs.forEach((input) => input.classList.add("is-saving"));
  profileSaveStatus.textContent = "正在保存";

  try {
    const nextSnapshot = await api.profile.updateNames(submitted);
    for (const input of profileInputs) {
      input.dataset.savedValue = nextSnapshot.profile[input.id];
      if (input.value.trim() === submitted[input.id]) {
        input.dataset.dirty = "false";
        clearProfileInputError(input);
      }
    }
    renderSnapshot(nextSnapshot);
    profileSaveStatus.textContent = "已保存";
  } catch (error) {
    const message = error instanceof Error ? error.message.replace(/^.*Error: /, "") : "保存失败";
    const unchanged = profileInputs.filter(input =>
      isDirty(input) && input.value.trim() === submitted[input.id]
    );
    const invalid = unchanged.find(input => message.includes(input === petName ? "宠物名字" : "主人称呼"))
      ?? unchanged[0];
    if (invalid) {
      invalid.setAttribute("aria-invalid", "true");
      invalid.setCustomValidity(message);
      invalid.title = message;
    }
    profileSaveStatus.textContent = message;
  } finally {
    profileInputs.forEach((input) => input.classList.remove("is-saving"));
  }
}

function handleProfileInput(event) {
  const input = event.currentTarget;
  input.dataset.dirty = String(profileSaveInFlight !== null || input.value !== input.dataset.savedValue);
  clearProfileInputError(input);
  renderProfileName(input, input.value);
}

function handleProfileKeydown(event) {
  const input = event.currentTarget;
  if (event.key === "Enter") {
    event.preventDefault();
    event.stopPropagation();
    input.blur();
  } else if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    restoreProfileInput(input);
    input.blur();
  }
}

function renderAvatar(profile) {
  if (profile.avatarUrl) {
    avatarImage.src = profile.avatarUrl;
    avatarImage.hidden = false;
    avatarDefault.hidden = true;
    avatarFallback.hidden = true;
    return;
  }

  avatarImage.hidden = true;
  avatarImage.removeAttribute("src");
  avatarDefault.hidden = false;
  avatarFallback.hidden = true;
}

function renderSnapshot(nextSnapshot) {
  if (!nextSnapshot) {
    return;
  }

  snapshot = nextSnapshot;
  renderProfileName(ownerName, nextSnapshot.profile.ownerName);
  renderProfileName(petName, nextSnapshot.profile.petName);
  renderAvatar(nextSnapshot.profile);

  connectionText.textContent =
    connectionLabels[nextSnapshot.connectionStatus] ?? "未检测到 Codex";
  connectionDot.className = `status-orb ${nextSnapshot.connectionStatus.replaceAll("_", "-")}`;
  activityText.textContent = activityLabels[nextSnapshot.codexStatus] ?? "空闲";

  levelValue.textContent = String(nextSnapshot.level);
  xpText.textContent = `${nextSnapshot.currentXp} / ${nextSnapshot.requiredXp}`;
  xpText.title = `本级 ${nextSnapshot.currentXp} 分，共需 ${nextSnapshot.requiredXp} 分；累计 ${nextSnapshot.totalXp} 分`;
  renderGrowthRank(nextSnapshot.rank, nextSnapshot.level, nextSnapshot.totalXp);
  const progress = Math.max(
    0,
    Math.min(1, nextSnapshot.currentXp / Math.max(1, nextSnapshot.requiredXp))
  );
  levelProgressFill.style.width = `${progress * 100}%`;
  levelProgress.setAttribute("aria-valuemax", String(nextSnapshot.requiredXp));
  levelProgress.setAttribute("aria-valuenow", String(nextSnapshot.currentXp));

  const account = nextSnapshot.tokenSource === "account";
  todayTokens.textContent = formatTokens(nextSnapshot.todayTokens);
  todayTokens.title = (account ? "本机今日 · " : "") + exactTokens(nextSnapshot.todayTokens);
  totalTokens.textContent = nextSnapshot.accountUsageLoading
    ? "查询中…" : formatTokens(nextSnapshot.totalTokens, account);
  totalTokens.classList.toggle("small-metric", account && (nextSnapshot.totalTokens === null ||
    totalTokens.textContent.length >= 6));
  totalTokens.title = account
    ? nextSnapshot.accountUsageLoading ? "正在查询当前账号的官方累计用量"
      : nextSnapshot.totalTokens === null ? "当前账号用量暂不可用，请检查 Codex 登录和网络后重新检测"
        : `Codex 当前账号累计 · ${exactTokens(nextSnapshot.totalTokens)} Token`
    : exactTokens(nextSnapshot.totalTokens);
  if (account) {
    todayTokens.previousElementSibling.textContent = "本机今日";
    totalTokens.previousElementSibling.textContent = "账号累计";
    reconnectButton.title = "重新检测 Codex 并查询账号用量";
  }
  completedTasks.textContent = String(nextSnapshot.completedTasksToday);
}

function showProfileDialog() {
  profileError.hidden = true;
  profileDialog.showModal();
}

function closeProfileDialog() {
  profileDialog.close();
  profileError.hidden = true;
}

function waitForShareCapturePaint() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
}

async function captureSharePanel() {
  const activeElement = document.activeElement;
  if (activeElement instanceof HTMLElement) {
    activeElement.blur();
  }

  const animations = window.__olaPanelAnimations;
  animations?.pause?.();
  document.documentElement.classList.add("is-share-capture");
  try {
    animations?.renderAt?.(4032);
    await waitForShareCapturePaint();
    return await api.share.capturePanel();
  } finally {
    document.documentElement.classList.remove("is-share-capture");
    animations?.resume?.();
  }
}

async function openSharePreview() {
  if (shareButton.disabled) {
    return;
  }
  shareButton.disabled = true;
  shareButton.setAttribute("aria-busy", "true");
  try {
    await saveInlineProfile();
    const invalid = profileInputs.find(input => input.hasAttribute("aria-invalid"));
    if (invalid) {
      invalid.focus();
      invalid.reportValidity();
      return;
    }
    const current = await api.stats.getShareSnapshot();
    if (!current || profileSaveInFlight || profileInputs.some(isDirty)) return;
    renderSnapshot(current);

    // Freeze the local day and statistics together, even across midnight.
    const date = new Date(current.updatedAt);
    const localDate = [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0")
    ].join("-");
    const dataUrl = await renderDailyCard({
      localDate,
      owner: current.profile.ownerName, pet: current.profile.petName,
      avatar: current.profile.avatarUrl,
      level: current.level, xp: xpText.textContent,
      progress: Math.max(0, Math.min(1, current.currentXp / Math.max(1, current.requiredXp))),
      badges: [...growthRank.querySelectorAll("img")].map((image) => image.src),
      connection: connectionText.textContent, activity: activityText.textContent,
      connected: current.connectionStatus === "connected",
      tokenSource: current.tokenSource,
      today: formatTokens(current.todayTokens), total: formatTokens(current.totalTokens, current.tokenSource === "account"),
      tasks: current.completedTasksToday
    });
    await api.share.openPreview(dataUrl, localDate, current.shareRevision);
  } catch (error) {
    console.error(error);
  } finally {
    shareButton.disabled = false;
    shareButton.removeAttribute("aria-busy");
  }
}

avatarButton.addEventListener("click", showProfileDialog);
profileCloseButton.addEventListener("click", closeProfileDialog);

profileInputs.forEach((input) => {
  input.addEventListener("input", handleProfileInput);
  input.addEventListener("keydown", handleProfileKeydown);
  input.addEventListener("blur", () => void saveInlineProfile());
});

chooseAvatarButton.addEventListener("click", async () => {
  profileError.hidden = true;
  try {
    const nextSnapshot = await api.profile.chooseAvatar();
    if (nextSnapshot) {
      renderSnapshot(nextSnapshot);
    }
  } catch (error) {
    profileError.textContent = error instanceof Error ? error.message : "头像导入失败";
    profileError.hidden = false;
  }
});

resetAvatarButton.addEventListener("click", async () => {
  const nextSnapshot = await api.profile.resetAvatar();
  renderSnapshot(nextSnapshot);
});

reconnectButton.addEventListener("click", async () => {
  reconnectButton.disabled = true;
  reconnectButton.classList.add("is-detecting");
  connectionText.textContent = "检测中…";
  try {
    const nextSnapshot = await api.codex.reconnect();
    renderSnapshot(nextSnapshot);
  } catch (error) {
    console.error(error);
    connectionText.textContent = "读取失败";
    connectionDot.className = "status-orb connection-failed";
  } finally {
    reconnectButton.disabled = false;
    reconnectButton.classList.remove("is-detecting");
  }
});

shareButton.addEventListener("click", openSharePreview);

window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") {
    return;
  }
  if (profileDialog.open) {
    closeProfileDialog();
  } else {
    api.panel.close();
  }
});

async function boot() {
  startPanelDecorationAnimations().catch((error) => {
    console.error("Panel decoration animation failed", error);
  });
  api.events.onStatsChanged(renderSnapshot);
  renderSnapshot(await api.stats.getSnapshot());
}

boot().catch((error) => {
  console.error(error);
});
