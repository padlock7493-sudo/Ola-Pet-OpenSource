export const titleTiers = [
  [0, "新晋搭档"],
  [10_000_000, "进阶用户"],
  [100_000_000, "常驻伙伴"],
  [1_000_000_000, "资深用户"],
  [3_000_000_000, "深度玩家"],
  [10_000_000_000, "百亿同行者"]
];

const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const integer = new Intl.NumberFormat("zh-CN");

export function renderAnnualCard({
  year, throughDate, usageThroughDate, tokenSource, annualTokens, totalTokens, completedTasks, nickname
}) {
  const account = tokenSource === "account";
  const number = account ? new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }) : decimal;
  const title = totalTokens === null
    ? null
    : titleTiers.findLast(([minimum]) => totalTokens >= minimum)?.[1];
  const heading = `${year} 年度总结`;
  const titleLine = title ? `Codex ${title}认证` : "Codex 称号待解锁";
  const amount = annualTokens === null ? "—" : annualTokens >= 100_000_000
    ? `${number.format(annualTokens / 100_000_000)} 亿`
    : annualTokens >= 10_000 ? `${number.format(annualTokens / 10_000)} 万` : integer.format(annualTokens);
  const annualExact = annualTokens === null ? "暂无 Token 记录" : `${integer.format(annualTokens)} Token`;
  const cumulativeExact = totalTokens === null ? (account ? "暂不可用" : "暂无记录") : integer.format(totalTokens);

  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1440;
  const ctx = canvas.getContext("2d");
  const ink = "#faf0d4";
  const gold = "#d3ab62";
  const muted = "#bfb49c";
  const red = "#f08a80";
  const serif = '"Songti SC", "SimSun", Georgia, serif';
  const sans = '"Microsoft YaHei", "PingFang SC", sans-serif';

  function text(value, x, y, size, color, { weight = 400, align = "center", font = sans, maxWidth = 820 } = {}) {
    ctx.fillStyle = color;
    ctx.font = `${weight} ${size}px ${font}`;
    ctx.textAlign = align;
    ctx.fillText(value, x, y, maxWidth);
  }

  function stroke(points, closed = false) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    if (closed) ctx.closePath();
    ctx.stroke();
  }

  const paper = ctx.createLinearGradient(0, 0, 1080, 1440);
  paper.addColorStop(0, "#24231f");
  paper.addColorStop(0.53, "#181818");
  paper.addColorStop(1, "#111214");
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  for (const [x, y, radius, strength] of [[84, 101, 690, 0.31], [1006, 1348, 640, 0.29]]) {
    const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
    light.addColorStop(0, `rgba(151, 107, 49, ${strength})`);
    light.addColorStop(1, "rgba(151, 107, 49, 0)");
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  // Seed the fine paper grain so exports of the same certificate look identical.
  let grainSeed = 74613;
  function grainSample() {
    grainSeed = (Math.imul(grainSeed, 1664525) + 1013904223) >>> 0;
    return grainSeed / 4294967296;
  }
  for (let index = 0; index < 245000; index++) {
    ctx.fillStyle = grainSample() < 0.5 ? "rgba(255, 236, 196, 0.085)" : "rgba(0, 0, 0, 0.22)";
    const x = Math.floor(grainSample() * canvas.width);
    const y = Math.floor(grainSample() * canvas.height);
    ctx.fillRect(x, y, 1, 1);
  }

  ctx.strokeStyle = gold;
  ctx.lineWidth = 2.4;
  stroke([
    [137, 48], [943, 48], [943, 68], [1012, 68], [1012, 137], [1032, 137],
    [1032, 1303], [1012, 1303], [1012, 1372], [943, 1372], [943, 1392],
    [137, 1392], [137, 1372], [68, 1372], [68, 1303], [48, 1303],
    [48, 137], [68, 137], [68, 68], [137, 68]
  ], true);
  ctx.lineWidth = 1.2;
  for (const [x, y, sx, sy] of [[48, 48, 1, 1], [1032, 48, -1, 1], [1032, 1392, -1, -1], [48, 1392, 1, -1]]) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(sx, sy);
    stroke([[41, 101], [41, 41], [101, 41]]);
    ctx.restore();
  }

  text("O L A   P E T", 540, 152, 27, gold, { font: serif, weight: 700 });
  text(heading, 540, 276, 71, ink, { font: serif, weight: 700 });
  text(titleLine, 540, 358, 43, gold, { font: serif, weight: 700 });
  text("Ola Pet 个人纪念证书", 540, 407, 25, muted);
  ctx.globalAlpha = 0.62;
  ctx.lineWidth = 1;
  stroke([[446, 461], [634, 461]]);
  ctx.globalAlpha = 1;

  const foil = ctx.createLinearGradient(0, 574, 0, 772);
  for (const [stop, color] of [[0, "#fff4ce"], [0.39, "#e5bf76"], [0.6, "#a27335"], [0.77, "#f9dd9b"], [1, "#b58b48"]]) {
    foil.addColorStop(stop, color);
  }
  text(account ? "账号年度 Token" : "年度 Token", 540, 558, 30, muted);
  text(amount, 540, 753, 183, foil, { font: `Georgia, ${serif}`, weight: 700 });
  text(account && annualTokens === null ? "年度明细暂不可用" : annualExact, 540, 819, 29, muted);
  if (account && usageThroughDate) {
    text(`官方每日用量截至 ${usageThroughDate.replaceAll("-", ".")}`, 540, 865, 24, muted);
  }
  ctx.strokeStyle = "rgba(211, 171, 98, 0.3)";
  stroke([[540, 909], [540, 1010]]);
  text(account ? "账号累计 Token" : "累计 Token", 335, 925, 25, muted);
  text(cumulativeExact, 335, 986, 39, ink, { font: serif, weight: 700, maxWidth: 340 });
  text(account ? "本机年度任务完成" : "年度任务完成", 745, 925, 25, muted);
  text(`${integer.format(completedTasks)} 次`, 745, 986, 39, ink, { font: serif, weight: 700, maxWidth: 340 });

  const issueDate = throughDate.replaceAll("-", ".");
  const footerLeft = 510;
  const holder = `证书持有人：${nickname}`;
  const issued = `证书颁发日期：${issueDate}`;
  text(account ? "用量来自 Codex 当前账号" : "年度数据来自 Ola 本机记录", 157, 1280, 22, muted, { align: "left" });
  text(holder, footerLeft, 1162, 29, ink, { align: "left", maxWidth: 410 });
  text(issued, footerLeft, 1230, 29, ink, { align: "left", maxWidth: 410 });
  const footerWidth = Math.min(410, Math.max(ctx.measureText(holder).width, ctx.measureText(issued).width));

  ctx.save();
  ctx.translate(footerLeft + footerWidth / 2 + 114, 1167);
  ctx.scale(1.18, 1.18);
  ctx.rotate(-0.06);
  ctx.globalAlpha = 0.94;
  ctx.strokeStyle = red;
  for (const [radius, width] of [[110, 5], [99, 1.5]]) {
    ctx.beginPath();
    ctx.lineWidth = width;
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.stroke();
  }
  text("ChatGPT", 0, -37, 24, red, { font: serif, weight: 700 });
  ctx.fillStyle = red;
  ctx.fillRect(-57, -28, 114, 2);
  text("里程碑", 0, 26, 31, red, { font: serif, weight: 700 });
  text("CodeX用户认证", 0, 77, 17, red);
  ctx.restore();

  return {
    dataUrl: canvas.toDataURL("image/png"),
    description: `${heading}，${nickname}，${titleLine}，年度 ${annualExact}，累计 Token ${cumulativeExact}，年度任务完成 ${completedTasks} 次` +
      (account ? `，${usageThroughDate ? "账号用量截至 " + usageThroughDate : "账号年度明细暂不可用"}，任务来自本机` : "")
  };
}
