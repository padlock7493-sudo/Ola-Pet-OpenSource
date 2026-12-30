// Static paper artwork; every personal detail is drawn from the current panel.
const loadImage = (src) => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error("每日分享素材载入失败"));
  image.src = src;
});

const dailyMessages = [
  "每一次投入，都值得留下。",
  "今天的专注，是明天的底气。",
  "把热爱写进日常，把进步留给时间。",
  "不必声张，成长自有回响。",
  "一点点积累，也能抵达很远的地方。",
  "让灵感落地，让今天值得纪念。",
  "认真度过的一天，自有它的光。",
  "与灵感同行，与更好的自己相遇。",
  "今日有所创造，便不负这一程。",
  "慢慢来，每一步都算数。",
  "把想法变成现实，是今天的小小成就。",
  "保持好奇，下一份惊喜正在路上。",
  "每一个认真开始，都有无限可能。",
  "让时间见证，那些安静的努力。",
  "今天也向心中的作品，靠近了一点。",
  "留住此刻，也留住向前的自己。",
  "平凡的一天，也能写下不凡的想法。",
  "专注眼前，答案会在行动中浮现。",
  "愿今天的灵感，都有一个好归处。",
  "那些细小的突破，正在悄悄改变你。",
  "用耐心打磨，让作品替自己说话。",
  "给想法一点时间，给自己一点掌声。",
  "走过的每一步，都在拓宽未来。",
  "从一个念头开始，向一份作品前进。",
  "今日的尝试，是送给未来的礼物。",
  "心有所想，手有所创。",
  "在喜欢的事情里，找到自己的节奏。",
  "把每一次好奇，变成一次出发。",
  "不急着抵达，也别忘了欣赏沿途。",
  "为今天的小进展，留下一张纪念。",
  "这一页写满认真，下一页仍有期待。"
];
let lastDailyMessage = null;

function nextDailyMessage() {
  let previous = lastDailyMessage;
  try { previous = sessionStorage.getItem("ola:last-daily-message") ?? previous; } catch { /* Storage may be unavailable. */ }
  const candidates = dailyMessages.filter((message) => message !== previous);
  const message = candidates[Math.floor(Math.random() * candidates.length)];
  lastDailyMessage = message;
  try { sessionStorage.setItem("ola:last-daily-message", message); } catch { /* In-memory fallback still avoids repeats. */ }
  return message;
}

export async function renderDailyCard(data) {
  const background = await loadImage("./assets/panel/daily-paper-celadon.png");
  await document.fonts.ready;
  const canvas = document.createElement("canvas");
  canvas.width = 1536;
  canvas.height = 1024;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(background, 0, 0, 1536, 1024);
  const sans = '"Microsoft YaHei", "PingFang SC", sans-serif';
  const serif = '"Noto Serif CJK SC", "Songti SC", SimSun, serif';
  function text(value, x, y, size = 27, bold = false, align = "left", family = sans, maxWidth) {
    ctx.font = `${bold ? 700 : 400} ${size}px ${family}`;
    ctx.fillStyle = bold ? "#182c24" : "#254b36";
    ctx.textAlign = align;
    ctx.fillText(String(value), x, y, maxWidth);
  }
  ctx.save();
  // Match the photographed sheet's tilt; keep text sharp at export resolution.
  ctx.transform(1, 0.05, -0.13, 1, 170, 68);
  text("O L A   P E T", 60, 65, 23, true, "left", serif);
  text("每日分享", 625, 103, 62, true, "center", serif);
  text(`${data.owner} · 与 ${data.pet} 同行`, 625, 146, 23, false, "center", serif, 650);
  const [year, month, day] = data.localDate.split("-").map(Number);
  text(`${year}年${month}月${day}日`, 1220, 65, 23, false, "right");
  const avatar = await loadImage(data.avatar || "./assets/panel/default-avatar-lie-down.png");
  ctx.save();
  ctx.beginPath(); ctx.arc(210, 245, 47, 0, Math.PI * 2); ctx.clip();
  ctx.fillStyle = "#eef2e9"; ctx.fillRect(163, 198, 94, 94);
  const scale = Math.max(94 / avatar.width, 94 / avatar.height);
  ctx.drawImage(avatar, 210 - avatar.width * scale / 2, 245 - avatar.height * scale / 2, avatar.width * scale, avatar.height * scale);
  ctx.restore();
  text("主人", 292, 230); text(data.owner, 390, 230, 30, true, "left", sans, 180);
  text("昵称", 292, 275); text(data.pet, 390, 275, 30, true, "left", sans, 180);
  text(`成长等级  Lv.${data.level}`, 615, 230, 28, true);
  text(data.xp, 1080, 230, 24, true, "right");
  ctx.fillStyle = "#b7c7bf"; ctx.beginPath(); ctx.roundRect(615, 247, 370, 10, 5); ctx.fill();
  ctx.fillStyle = "#56844b"; ctx.beginPath(); ctx.roundRect(615, 247, 370 * data.progress, 10, 5); ctx.fill();
  let badgeX = 615;
  for (const src of data.badges) {
    const badge = await loadImage(src);
    ctx.drawImage(badge, badgeX, 271, 25, 25); badgeX += 30;
  }
  ctx.fillStyle = data.connected ? "#4f945c" : "#98a69f";
  ctx.beginPath(); ctx.arc(290, 372, 15, 0, Math.PI * 2); ctx.fill();
  text("Codex 状态：", 335, 382, 25);
  text(data.connection, 495, 382, 25, true, "left", sans, 220);
  // Keep both groups inside the raised strip, including four-character states.
  text("任务状态：", 740, 382, 25);
  text(data.activity, 880, 382, 25, true, "left", sans, 110);
  const account = data.tokenSource === "account";
  [[400, account ? "本机今日 Token" : "今日 Token", data.today],
    [600, account ? "账号累计 Token" : "累计 Token", data.total],
    [800, account ? "本机今日完成" : "今日完成", `${data.tasks} 次`]].forEach(([x, label, value]) => {
    text(label, x, 492, 24, false, "center");
    const unavailable = value === "暂不可用" || value === "--";
    text(value, x, 551, unavailable ? 30 : 46, true, "center", sans, 166);
  });
  text(nextDailyMessage(), 590, 705, 23, false, "center", serif, 850);
  ctx.restore();
  text("AF-S ●", 42, 1000, 20); text("50mm · f/4", 1495, 1000, 20, false, "right");
  return canvas.toDataURL("image/png");
}
