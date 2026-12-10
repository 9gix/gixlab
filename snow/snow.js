"use strict";
/*
Snow simulation — night-sky edition
by Eugene

Layers: far/mid/near flakes with depth-based size, speed and opacity.
Features: twinkling stars, moon glow, wind gusts, mouse repulsion,
snow piling on the message text and on the ground (heightfield drifts
with slope sliding), a decorated christmas tree with presents, and
santa flying across the sky.

URL params: message, line-height, font, from
*/

const getURLParameter = (name) =>
  decodeURIComponent(
    (new RegExp("[?|&]" + name + "=([^&;]+?)(&|#|;|$)").exec(location.search) || [, ""])[1].replace(/\+/g, "%20")
  ) || null;

const canvas = document.getElementById("snow-canvas");
const ctx = canvas.getContext("2d");

let W, H;
let bg, bgCtx;      // sky gradient + moon + message text
let maskData;       // text pixels (alpha), used for landing collision
let pile;           // accumulated snow (landed flakes stamped here)
let pileCtx;
let treeCanvas;     // pre-rendered christmas tree + presents
let drifts;         // ground snow heightfield, drifts[x] = px from bottom
let textTop;        // top y of snow accumulated on the message text per column
let letterTop;      // topmost text pixel y per column (for pile-height cap)
let messageLineHeight = 0;
let stars = [];
let flakes = [];
const mouse = { x: -9999, y: -9999 };

const rand = (a, b) => a + Math.random() * (b - a);

// --- sprites (pre-rendered for fast drawImage) ---

// crisp core with a soft halo — reads as a snowflake, not a cotton ball
function makeDot(mid) {
  const s = document.createElement("canvas");
  s.width = s.height = 64;
  const c = s.getContext("2d");
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.32, "rgba(255,255,255,0.92)");
  g.addColorStop(0.5, mid);
  g.addColorStop(0.75, "rgba(215,230,255,0.1)");
  g.addColorStop(1, "rgba(215,230,255,0)");
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 64);
  return s;
}
const dotWhite = makeDot("rgba(228,238,255,0.4)");
const dotBlue = makeDot("rgba(198,218,255,0.45)");

// six-arm crystal with side branches, for the near layer
function makeCrystal() {
  const s = document.createElement("canvas");
  s.width = s.height = 64;
  const c = s.getContext("2d");
  c.translate(32, 32);
  c.lineCap = "round";
  for (let pass = 0; pass < 2; pass++) {
    c.strokeStyle = pass === 0 ? "rgba(200,220,255,0.45)" : "rgba(255,255,255,0.95)";
    c.lineWidth = pass === 0 ? 6 : 2.4;
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      const dx = Math.cos(a), dy = Math.sin(a);
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(dx * 26, dy * 26);
      const bx = dx * 16, by = dy * 16;
      c.moveTo(bx, by);
      c.lineTo(bx + Math.cos(a + 0.9) * 8, by + Math.sin(a + 0.9) * 8);
      c.moveTo(bx, by);
      c.lineTo(bx + Math.cos(a - 0.9) * 8, by + Math.sin(a - 0.9) * 8);
      c.stroke();
    }
  }
  return s;
}
const crystalSprite = makeCrystal();

// solid-core sprite for the pile: snow sits ON the surface, no halo gap
function makePileSprite() {
  const s = document.createElement("canvas");
  s.width = s.height = 64;
  const c = s.getContext("2d");
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.5, "rgba(252,254,255,0.98)");
  g.addColorStop(0.72, "rgba(240,246,255,0.75)");
  g.addColorStop(0.88, "rgba(230,240,255,0.25)");
  g.addColorStop(1, "rgba(230,240,255,0)");
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 64);
  return s;
}
const pileSprite = makePileSprite();

// depth layers: [count, size range, fall speed px/s, base alpha]
const LAYERS = [
  { count: 260, size: [0.6, 1.3], speed: [18, 32], alpha: 0.35 },
  { count: 200, size: [1.3, 2.4], speed: [38, 62], alpha: 0.6 },
  { count: 110, size: [2.4, 4.4], speed: [72, 115], alpha: 0.9 },
];
const FLAKE_SCALE = 3.4;

function makeFlake(layer, y) {
  const L = LAYERS[layer];
  return {
    layer,
    size: rand(L.size[0], L.size[1]),
    speed: rand(L.speed[0], L.speed[1]),
    alpha: L.alpha * rand(0.8, 1),
    phase: rand(0, Math.PI * 2),
    sway: rand(0.3, 0.9) * (0.5 + layer * 0.4),
    crystal: layer === 2 && Math.random() < 0.85,
    sprite: Math.random() < 0.25 ? dotBlue : dotWhite,
    slideDir: 0,
    x: rand(0, W),
    y: y !== undefined ? y : rand(-40, -5),
  };
}

function initFlakes() {
  flakes = [];
  LAYERS.forEach((L, layer) => {
    for (let i = 0; i < L.count; i++) {
      // spread first generation across the whole sky so it snows immediately
      flakes.push(makeFlake(layer, rand(-H * 0.1, H)));
    }
  });
}

function initStars() {
  stars = [];
  const n = Math.floor((W * H) / 9000);
  for (let i = 0; i < n; i++) {
    stars.push({
      x: rand(0, W),
      y: rand(0, H * 0.85),
      r: rand(0.4, 1.4),
      base: rand(0.25, 0.8),
      phase: rand(0, Math.PI * 2),
      speed: rand(0.0006, 0.0025),
    });
  }
}

// --- text layout (kept from the original: wraps, URL-overridable) ---
function wrapText(context, text, x, y, maxWidth, lineHeight) {
  const words = text.split(" ");
  let line = "";
  for (let n = 0; n < words.length; n++) {
    const testLine = line + words[n] + " ";
    if (context.measureText(testLine).width > maxWidth && n > 0) {
      context.fillText(line, x, y);
      line = words[n] + " ";
      y += lineHeight;
    } else {
      line = testLine;
    }
  }
  context.fillText(line, x, y);
  return y;
}

function fillTextMultiLine(context, text, x, y, maxWidth, lineHeight) {
  text.split("\\n").forEach((paragraph) => {
    y = wrapText(context, paragraph, x, y, maxWidth, lineHeight) + lineHeight;
  });
  return y;
}

function getMessageFontSize() {
  const ratio = 70 / 1000;
  return (0.5 * canvas.height + 0.5 * canvas.width) * ratio;
}

function getFont() {
  return "700 " + (getMessageFontSize() | 0) + "px 'Mountains of Christmas', Papyrus, 'Brush Script MT', cursive";
}

function getLineHeight() {
  const ratio = 100 / 800;
  return (0.5 * canvas.height + 0.5 * canvas.width) * ratio;
}

function drawMessage(c) {
  const message = getURLParameter("message") || "Wishing you joy, warmth, and a Merry Christmas!";
  const lineHeight = parseInt(getURLParameter("line-height"), 10) || getLineHeight();
  c.font = getURLParameter("font") || getFont();
  c.fillStyle = "rgba(232,238,255,0.92)";
  c.textAlign = "left";
  const endY = fillTextMultiLine(c, message, W * 0.2, H * 0.2, W * 0.6, lineHeight);

  // signature flows from the message: same family, warmer and brighter
  const from = getURLParameter("from") || "Alethea / Eugene";
  c.font = "700 " + Math.round(getMessageFontSize() * 0.55) + "px 'Mountains of Christmas', 'Courier New', monospace";
  c.fillStyle = "rgba(255,205,214,0.9)";
  c.fillText("~ " + from, W * 0.2, endY + lineHeight * 0.5);
}

function drawSky(c) {
  const g = c.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, "#0a1030");
  g.addColorStop(0.55, "#070b1e");
  g.addColorStop(1, "#04060f");
  c.fillStyle = g;
  c.fillRect(0, 0, W, H);

  // moon with soft glow
  const mx = W * 0.82, my = H * 0.16, mr = Math.min(W, H) * 0.045;
  const glow = c.createRadialGradient(mx, my, mr * 0.4, mx, my, mr * 5);
  glow.addColorStop(0, "rgba(220,230,255,0.35)");
  glow.addColorStop(0.4, "rgba(200,215,255,0.08)");
  glow.addColorStop(1, "rgba(200,215,255,0)");
  c.fillStyle = glow;
  c.fillRect(mx - mr * 5, my - mr * 5, mr * 10, mr * 10);
  c.fillStyle = "#e9eefb";
  c.beginPath();
  c.arc(mx, my, mr, 0, Math.PI * 2);
  c.fill();
  // craters
  c.fillStyle = "rgba(190,200,225,0.5)";
  [[0.3, -0.2, 0.22], [-0.35, 0.25, 0.16], [0.1, 0.4, 0.12]].forEach(([dx, dy, r]) => {
    c.beginPath();
    c.arc(mx + dx * mr, my + dy * mr, r * mr, 0, Math.PI * 2);
    c.fill();
  });

  drawMessage(c);
}

// --- christmas tree + presents (pre-rendered) ---
function drawStar(c, x, y, points, outer, inner) {
  c.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i * Math.PI) / points - Math.PI / 2;
    const px = x + Math.cos(a) * r, py = y + Math.sin(a) * r;
    if (i === 0) c.moveTo(px, py); else c.lineTo(px, py);
  }
  c.closePath();
  c.fill();
}

// one foliage tier: apex on top, sides flaring out, concave (drooping) bottom
function tierPath(c, cx, topY, bottomY, halfW, droop) {
  c.beginPath();
  c.moveTo(cx, topY);
  c.quadraticCurveTo(cx + halfW * 0.5, topY + (bottomY - topY) * 0.55, cx + halfW, bottomY);
  c.quadraticCurveTo(cx, bottomY - droop, cx - halfW, bottomY);
  c.quadraticCurveTo(cx - halfW * 0.5, topY + (bottomY - topY) * 0.55, cx, topY);
  c.closePath();
}

function pointOnQuad(p0, cp, p1, t) {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * cp.x + t * t * p1.x,
    y: u * u * p0.y + 2 * u * t * cp.y + t * t * p1.y,
  };
}

function drawTree(c) {
  const th = H * 0.28;
  const cx = W * 0.5;
  const baseY = H;
  const tw = th * 0.75;
  const droop = th * 0.05;

  // trunk
  c.fillStyle = "#5b3a24";
  c.fillRect(cx - tw * 0.065, baseY - th * 0.12, tw * 0.13, th * 0.12);

  // three overlapping tiers, darker at the bottom
  const shades = ["#0f3d22", "#155f33", "#1a7a40"];
  const tiers = [];
  for (let i = 0; i < 3; i++) {
    const topY = baseY - th * (0.46 + i * 0.26);
    const bottomY = baseY - th * (0.10 + i * 0.26);
    const halfW = tw * (0.58 - i * 0.15);
    tiers.push({ topY, bottomY, halfW });
    c.fillStyle = shades[i];
    tierPath(c, cx, topY, bottomY, halfW, droop);
    c.fill();
  }

  // garland lights along each tier's bottom curve
  const lights = ["#ef4444", "#fbbf24", "#60a5fa", "#4ade80"];
  tiers.forEach((tier, i) => {
    const p0 = { x: cx - tier.halfW, y: tier.bottomY };
    const p1 = { x: cx + tier.halfW, y: tier.bottomY };
    const cp = { x: cx, y: tier.bottomY - droop };
    c.strokeStyle = "rgba(212,175,55,0.45)";
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(p0.x, p0.y);
    c.quadraticCurveTo(cp.x, cp.y, p1.x, p1.y);
    c.stroke();
    for (let k = 1; k <= 7; k++) {
      const p = pointOnQuad(p0, cp, p1, k / 8);
      const col = lights[(k + i) % lights.length];
      c.globalAlpha = 0.25;
      c.fillStyle = col;
      c.beginPath(); c.arc(p.x, p.y, 4, 0, Math.PI * 2); c.fill();
      c.globalAlpha = 1;
      c.beginPath(); c.arc(p.x, p.y, 1.8, 0, Math.PI * 2); c.fill();
    }
  });

  // baubles
  const baubleColors = ["#ef4444", "#fbbf24", "#60a5fa", "#e5e7eb"];
  for (let k = 0; k < 12; k++) {
    const tier = tiers[k % 3];
    const tierH = tier.bottomY - tier.topY;
    const by = tier.bottomY - tierH * (0.25 + Math.abs(Math.sin(k * 5.7)) * 0.45);
    const bx = cx + Math.sin(k * 7.3) * tier.halfW * 0.55;
    c.fillStyle = baubleColors[k % 4];
    c.beginPath(); c.arc(bx, by, 2.8, 0, Math.PI * 2); c.fill();
    c.fillStyle = "rgba(255,255,255,0.7)";
    c.beginPath(); c.arc(bx - 0.9, by - 0.9, 0.8, 0, Math.PI * 2); c.fill();
  }

  // star on top with glow
  const sy = baseY - th * 1.0;
  const glow = c.createRadialGradient(cx, sy, 0, cx, sy, 22);
  glow.addColorStop(0, "rgba(255,220,120,0.9)");
  glow.addColorStop(1, "rgba(255,220,120,0)");
  c.fillStyle = glow;
  c.fillRect(cx - 22, sy - 22, 44, 44);
  c.fillStyle = "#fde68a";
  drawStar(c, cx, sy, 5, 9, 4);
}

function drawGift(c, x, w, h, boxColor, ribbonColor) {
  const y = H; // sits on the ground
  c.fillStyle = boxColor;
  c.fillRect(x - w / 2, y - h, w, h);
  c.fillRect(x - w / 2 - 2, y - h, w + 4, h * 0.22); // lid
  c.fillStyle = ribbonColor;
  c.fillRect(x - w * 0.08, y - h, w * 0.16, h);       // vertical ribbon
  c.fillRect(x - w / 2 - 2, y - h * 0.78, w + 4, h * 0.1); // ribbon on lid
  c.beginPath();
  c.ellipse(x - w * 0.14, y - h - 3, w * 0.14, 4, -0.4, 0, Math.PI * 2);
  c.ellipse(x + w * 0.14, y - h - 3, w * 0.14, 4, 0.4, 0, Math.PI * 2);
  c.fill(); // bow
}

function drawPresents(c) {
  const th = H * 0.28;
  const cx = W * 0.5;
  const tw = th * 0.75;
  drawGift(c, cx - tw * 0.78, th * 0.2, th * 0.16, "#b91c1c", "#fbbf24");
  drawGift(c, cx + tw * 0.72, th * 0.24, th * 0.19, "#1d4ed8", "#cbd5e1");
  drawGift(c, cx + tw * 0.34, th * 0.14, th * 0.11, "#7c3aed", "#ef4444");
}

function buildTreeCanvas() {
  treeCanvas = document.createElement("canvas");
  treeCanvas.width = W; treeCanvas.height = H;
  const c = treeCanvas.getContext("2d");
  drawTree(c);
  drawPresents(c);
  drawSnowman(c, snowmanX());
}

// --- snowman ---
function snowmanX() {
  const cx = W * 0.5;
  const tw = H * 0.21;
  return Math.max(cx - tw * 1.35, H * 0.09);
}

function drawSnowFigure(c, x, baseY, R, decorate) {
  // three snowballs
  c.fillStyle = "#f4f7fc";
  c.beginPath(); c.arc(x, baseY - R, R, 0, Math.PI * 2); c.fill();
  c.beginPath(); c.arc(x, baseY - R * 2.55, R * 0.72, 0, Math.PI * 2); c.fill();
  c.beginPath(); c.arc(x, baseY - R * 3.85, R * 0.5, 0, Math.PI * 2); c.fill();
  // soft shading on the underside
  c.fillStyle = "rgba(185,200,228,0.35)";
  c.beginPath(); c.ellipse(x, baseY - R * 0.35, R * 0.85, R * 0.4, 0, 0, Math.PI); c.fill();

  if (!decorate) return;

  // twig arms
  c.strokeStyle = "#6b4a2f";
  c.lineWidth = Math.max(1.5, R * 0.09);
  c.lineCap = "round";
  c.beginPath();
  c.moveTo(x - R * 0.6, baseY - R * 2.5); c.lineTo(x - R * 1.5, baseY - R * 3.1);
  c.moveTo(x - R * 1.2, baseY - R * 2.9); c.lineTo(x - R * 1.35, baseY - R * 3.4);
  c.moveTo(x + R * 0.6, baseY - R * 2.5); c.lineTo(x + R * 1.5, baseY - R * 3.0);
  c.stroke();

  // coal: eyes, smile, buttons
  c.fillStyle = "#1f2937";
  c.beginPath(); c.arc(x - R * 0.18, baseY - R * 3.95, R * 0.06, 0, Math.PI * 2); c.fill();
  c.beginPath(); c.arc(x + R * 0.18, baseY - R * 3.95, R * 0.06, 0, Math.PI * 2); c.fill();
  for (let i = -2; i <= 2; i++) {
    c.beginPath();
    c.arc(x + i * R * 0.09, baseY - R * 3.7 + Math.abs(i) * R * 0.035, R * 0.035, 0, Math.PI * 2);
    c.fill();
  }
  c.beginPath(); c.arc(x, baseY - R * 2.3, R * 0.07, 0, Math.PI * 2); c.fill();
  c.beginPath(); c.arc(x, baseY - R * 2.72, R * 0.07, 0, Math.PI * 2); c.fill();

  // carrot nose
  c.fillStyle = "#f97316";
  c.beginPath();
  c.moveTo(x, baseY - R * 3.88);
  c.lineTo(x + R * 0.52, baseY - R * 3.8);
  c.lineTo(x, baseY - R * 3.74);
  c.closePath();
  c.fill();

  // scarf
  c.strokeStyle = "#dc2626";
  c.lineWidth = R * 0.22;
  c.beginPath();
  c.moveTo(x - R * 0.45, baseY - R * 3.42);
  c.quadraticCurveTo(x, baseY - R * 3.26, x + R * 0.45, baseY - R * 3.42);
  c.stroke();
  c.beginPath();
  c.moveTo(x + R * 0.3, baseY - R * 3.34);
  c.lineTo(x + R * 0.44, baseY - R * 2.88);
  c.stroke();

  // santa hat
  c.fillStyle = "#dc2626";
  c.beginPath();
  c.moveTo(x - R * 0.42, baseY - R * 4.22);
  c.lineTo(x + R * 0.42, baseY - R * 4.22);
  c.lineTo(x + R * 0.16, baseY - R * 4.95);
  c.closePath();
  c.fill();
  c.fillStyle = "#ffffff";
  c.fillRect(x - R * 0.48, baseY - R * 4.32, R * 0.96, R * 0.18);
  c.beginPath(); c.arc(x + R * 0.2, baseY - R * 5.0, R * 0.15, 0, Math.PI * 2); c.fill();
}

function drawSnowman(c, x) {
  drawSnowFigure(c, x, H, H * 0.04, true);
}

function drawBuildSnowman(c) {
  if (build.mode !== "build" || build.stage <= 0) return;
  const scale = build.stage / build.patches;
  const R = H * 0.038 * (0.3 + 0.7 * scale);
  const col = Math.max(0, Math.min(W - 1, build.x | 0));
  const baseY = H - (drifts[col] || 0);
  drawSnowFigure(c, build.x, baseY, R, scale >= 0.98);
}

// steep or top-heavy piles slump: snow transfers from the peak to lower neighbors
function collapseText() {
  const maxDiff = 5;
  const maxPile = H * 0.025;
  const rowGap = messageLineHeight * 0.5; // never bridge across text lines
  for (let i = 0; i < 80; i++) {
    const x = 1 + randInt(W - 2);
    if (textTop[x] >= H) continue;
    // top-heavy: cap the pile above the letter
    if (letterTop[x] - textTop[x] > maxPile) {
      const excess = letterTop[x] - textTop[x] - maxPile;
      textTop[x] += excess * 0.2;
      stamp(x, textTop[x], rand(1, 2.2));
    }
    // left neighbor is the peak
    const dL = textTop[x] - textTop[x - 1];
    if (textTop[x - 1] < H && dL > maxDiff && dL < rowGap) {
      const move = dL * 0.12;
      textTop[x - 1] += move;
      textTop[x] -= move;
      stamp(x - 0.5, textTop[x], rand(1, 2.2));
    }
    // right neighbor is the peak
    const dR = textTop[x] - textTop[x + 1];
    if (textTop[x + 1] < H && dR > maxDiff && dR < rowGap) {
      const move = dR * 0.12;
      textTop[x + 1] += move;
      textTop[x] -= move;
      stamp(x + 0.5, textTop[x], rand(1, 2.2));
    }
  }
}

// --- kids: snowball fights & snowman building ---
const kidU = () => H * 0.012;
const KID_SPEED = () => H * 0.055;
const puffs = [];

const kids = [
  { x: 0, dir: 1, coat: "#2563eb", hat: "#fbbf24", state: "wander", timer: 0, goalX: 0, walk: 0, throwIn: 0, moving: false, carrying: false },
  { x: 0, dir: -1, coat: "#dc2626", hat: "#4ade80", state: "wander", timer: 0, goalX: 0, walk: 0, throwIn: 0, moving: false, carrying: false },
];
const ball = { state: "held", owner: 0, x: 0, y: 0, t: 0, T: 0.9, from: { x: 0, y: 0 }, to: { x: 0, y: 0 }, hitSanta: false };
const build = { mode: "fight", modeTimer: 18, throws: 0, throwsGoal: 6, x: 0, stage: 0, patches: 8 };

function kidBounds() {
  return [H * 0.05, W - H * 0.05];
}

function resetFight() {
  kids[0].x = W * 0.62;
  kids[1].x = W * 0.78;
  kids.forEach((k, i) => {
    k.state = "wander";
    k.timer = rand(0.5, 1.5);
    k.goalX = k.x;
    k.walk = 0;
    k.moving = false;
    k.carrying = false;
    k.throwIn = rand(1, 2.5) + i * 1.5;
  });
  ball.state = "held";
  ball.owner = 0;
  build.mode = "fight";
  build.modeTimer = rand(14, 26);
  build.throws = 0;
  build.throwsGoal = randInt(4, 8);
  puffs.length = 0;
}

function startBuild() {
  build.mode = "build";
  build.x = rand(W * 0.12, W * 0.35);
  build.stage = 0;
  build.patches = randInt(6, 10);
  ball.state = "held";
  ball.owner = 0;
  kids.forEach((k) => {
    k.state = "toPile";
    k.goalX = pickPileSpot();
    k.carrying = false;
    k.timer = 0;
  });
}

function pickPileSpot() {
  for (let i = 0; i < 8; i++) {
    const x = rand(W * 0.06, W * 0.94);
    const col = Math.max(0, Math.min(W - 1, x | 0));
    if (drifts[col] > 1.5) return x;
  }
  return rand(W * 0.06, W * 0.94);
}

function handPos(kidX, dir, pose) {
  const u = kidU();
  const shoulderY = H - 4.4 * u;
  return pose === "throw"
    ? { x: kidX - dir * 1.6 * u, y: shoulderY - 0.9 * u }
    : { x: kidX + dir * 1.7 * u, y: shoulderY - 0.2 * u };
}

function moveKid(k, targetX, speed, dt) {
  const [lo, hi] = kidBounds();
  const dx = targetX - k.x;
  if (Math.abs(dx) < 1) { k.moving = false; return; }
  const step = Math.sign(dx) * Math.min(speed * dt, Math.abs(dx));
  k.x = Math.max(lo, Math.min(hi, k.x + step));
  k.walk += dt * 11;
  k.moving = true;
}

function drawKid(c, x, dir, coat, hat, pose, walkPhase, moving) {
  const u = kidU();
  const baseY = H;
  const hipY = baseY - 2.4 * u;
  const shoulderY = baseY - 4.4 * u;
  const headY = baseY - 5.6 * u;
  const swing = moving ? Math.sin(walkPhase) * 0.7 * u : 0;
  const bob = moving ? Math.abs(Math.sin(walkPhase)) * 0.15 * u : 0;

  c.save();
  c.translate(x, -bob);
  c.scale(dir, 1); // drawn facing right, mirrored by dir

  // legs + boots, swinging while walking
  c.strokeStyle = "#374151";
  c.lineWidth = u * 0.5;
  c.lineCap = "round";
  c.beginPath();
  c.moveTo(-0.4 * u, hipY); c.lineTo(-0.4 * u + swing, baseY - 0.3 * u + bob);
  c.moveTo(0.4 * u, hipY); c.lineTo(0.4 * u - swing, baseY - 0.3 * u + bob);
  c.stroke();
  c.fillStyle = "#1f2937";
  c.beginPath(); c.ellipse(-0.4 * u + swing, baseY - 0.15 * u + bob, 0.55 * u, 0.3 * u, 0, 0, Math.PI * 2); c.fill();
  c.beginPath(); c.ellipse(0.4 * u - swing, baseY - 0.15 * u + bob, 0.55 * u, 0.3 * u, 0, 0, Math.PI * 2); c.fill();

  // coat
  c.fillStyle = coat;
  c.beginPath();
  c.ellipse(0, (hipY + shoulderY) / 2, 1.05 * u, (hipY - shoulderY) / 2 + 0.3 * u, 0, 0, Math.PI * 2);
  c.fill();

  // arms + mittens by pose
  c.strokeStyle = coat;
  c.lineWidth = u * 0.45;
  c.beginPath();
  if (pose === "throw") {
    c.moveTo(-0.6 * u, shoulderY + 0.4 * u); c.lineTo(-1.6 * u, shoulderY - 0.9 * u);
    c.moveTo(0.6 * u, shoulderY + 0.4 * u); c.lineTo(1.5 * u, shoulderY + 0.9 * u);
  } else if (pose === "catch") {
    c.moveTo(-0.6 * u, shoulderY + 0.4 * u); c.lineTo(-1.4 * u, shoulderY + 1.0 * u);
    c.moveTo(0.6 * u, shoulderY + 0.4 * u); c.lineTo(1.7 * u, shoulderY - 0.2 * u);
  } else {
    c.moveTo(-0.7 * u, shoulderY + 0.3 * u); c.lineTo(-0.9 * u - swing * 0.5, shoulderY + 1.5 * u);
    c.moveTo(0.7 * u, shoulderY + 0.3 * u); c.lineTo(0.9 * u + swing * 0.5, shoulderY + 1.5 * u);
  }
  c.stroke();
  c.fillStyle = hat;
  if (pose === "throw") {
    c.beginPath(); c.arc(-1.6 * u, shoulderY - 0.9 * u, 0.4 * u, 0, Math.PI * 2); c.fill();
  } else if (pose === "catch") {
    c.beginPath(); c.arc(1.7 * u, shoulderY - 0.2 * u, 0.4 * u, 0, Math.PI * 2); c.fill();
  }

  // head
  c.fillStyle = "#fde8d0";
  c.beginPath(); c.arc(0, headY, 1.05 * u, 0, Math.PI * 2); c.fill();
  c.fillStyle = "#1f2937";
  c.beginPath(); c.arc(0.35 * u, headY - 0.15 * u, 0.12 * u, 0, Math.PI * 2); c.fill();
  c.strokeStyle = "#1f2937";
  c.lineWidth = 0.1 * u;
  c.beginPath(); c.arc(0.3 * u, headY + 0.35 * u, 0.3 * u, 0.2, Math.PI - 0.6); c.stroke();

  // beanie + pompom
  c.fillStyle = hat;
  c.beginPath();
  c.arc(0, headY - 0.25 * u, 1.05 * u, Math.PI, 0);
  c.fill();
  c.fillRect(-1.05 * u, headY - 0.45 * u, 2.1 * u, 0.35 * u);
  c.beginPath(); c.arc(0, headY - 1.35 * u, 0.35 * u, 0, Math.PI * 2); c.fill();

  c.restore();
}

function impactPuff(x, y, n) {
  for (let i = 0; i < (n || 6); i++) {
    puffs.push({ x, y, vx: rand(-35, 35), vy: rand(-55, -15), life: 1 });
  }
}

// kids sweep the snow around them so the ground never buries the scene
function clearSnowZone(dt) {
  const u = kidU();
  const factor = 1 - 0.18 * dt;
  kids.forEach((k) => {
    const L = Math.max(1, (k.x - 3 * u) | 0);
    const R = Math.min(W - 2, (k.x + 3 * u) | 0);
    for (let x = L; x <= R; x++) {
      const oldD = drifts[x];
      if (oldD <= 0.2) continue;
      const newD = oldD * factor;
      pileCtx.clearRect(x - 4, H - oldD - 8, 8, oldD - newD + 8);
      drifts[x] = newD;
    }
  });
}

function clearPulse(x) {
  const u = kidU();
  const L = Math.max(1, (x - 3 * u) | 0);
  const R = Math.min(W - 2, (x + 3 * u) | 0);
  for (let i = L; i <= R; i++) {
    const oldD = drifts[i];
    if (oldD <= 0.5) continue;
    const newD = oldD * 0.85;
    pileCtx.clearRect(i - 4, H - oldD - 8, 8, oldD - newD + 8);
    drifts[i] = newD;
  }
}

function releaseBall(k) {
  const u = kidU();
  const other = kids[1 - kids.indexOf(k)];
  const [lo, hi] = kidBounds();
  let targetX;
  let toSanta = false;
  // sometimes aim straight at santa, leading the flight
  if (Math.random() < 0.25 && santa.x > -40 && santa.x < W + 40) {
    targetX = santa.x + santa.dir * 60;
    toSanta = true;
  } else {
    // mostly miss: wide random offset, occasionally on target
    let offset = rand(-4.5, 4.5) * u;
    if (Math.random() < 0.25) offset = rand(-1.2, 1.2) * u;
    targetX = Math.max(lo, Math.min(other.x + offset, hi));
  }
  const col = Math.max(0, Math.min(W - 1, targetX | 0));
  ball.from = handPos(k.x, k.dir, "throw");
  ball.to = toSanta
    ? { x: targetX, y: santaY(performance.now()) }
    : { x: targetX, y: H - drifts[col] - u * 0.4 };
  ball.hitSanta = toSanta;
  ball.t = 0;
  ball.T = rand(0.45, 0.65); // fast and flat
  ball.state = "flying";
  build.throws++;
  k.state = "wander";
  k.timer = rand(0.8, 1.8);
  k.goalX = k.x;
  k.throwIn = rand(2, 4);
}

function updateKidFight(k, i, other, dt, speed, u) {
  const [lo, hi] = kidBounds();
  // face the ball when it matters, otherwise the opponent
  const faceX = ball.state === "landed" || ball.state === "falling" || k.state === "chase" ? ball.x : other.x;
  k.dir = faceX >= k.x ? 1 : -1;

  if (k.state === "wander") {
    k.timer -= dt;
    if (k.timer <= 0) {
      k.goalX = rand(lo, hi);
      k.timer = rand(2, 4);
    }
    moveKid(k, k.goalX, speed, dt);
    if (i === ball.owner && ball.state === "held") {
      k.throwIn -= dt;
      if (k.throwIn <= 0) { k.state = "windup"; k.timer = 0.25; }
    }
  } else if (k.state === "windup") {
    k.timer -= dt;
    k.moving = false;
    if (k.timer <= 0) releaseBall(k);
  } else if (k.state === "chase") {
    moveKid(k, ball.x, speed * 1.25, dt);
    if (Math.abs(k.x - ball.x) < 0.8 * u) { k.state = "collect"; k.timer = 0.5; }
  } else if (k.state === "collect") {
    k.timer -= dt;
    k.moving = false;
    if (k.timer <= 0) {
      ball.state = "held";
      ball.owner = i;
      k.throwIn = rand(1.5, 3.5);
      k.state = "wander";
      k.timer = rand(0.8, 1.8);
      k.goalX = k.x;
      clearPulse(k.x);
      const col = Math.max(0, Math.min(W - 1, k.x | 0));
      impactPuff(k.x, H - drifts[col] - u, 3);
    }
  }
}

function updateKidBuild(k, i, dt, speed, u) {
  if (k.state === "toPile") {
    k.dir = k.goalX >= k.x ? 1 : -1;
    moveKid(k, k.goalX, speed, dt);
    if (!k.moving) { k.state = "collect"; k.timer = 0.6; }
  } else if (k.state === "collect") {
    k.timer -= dt;
    k.moving = false;
    k.dir = build.x >= k.x ? 1 : -1;
    if (k.timer <= 0) {
      const col = Math.max(0, Math.min(W - 1, k.x | 0));
      clearPulse(k.x);
      impactPuff(k.x, H - drifts[col] - u, 3);
      k.carrying = true;
      k.state = "carry";
      const side = i === 0 ? -1 : 1;
      k.goalX = build.x + side * 2.4 * u;
    }
  } else if (k.state === "carry") {
    k.dir = k.goalX >= k.x ? 1 : -1;
    moveKid(k, k.goalX, speed * 0.8, dt);
    if (!k.moving) { k.state = "addPatch"; k.timer = 0.5; }
  } else if (k.state === "addPatch") {
    k.timer -= dt;
    k.moving = false;
    k.dir = build.x >= k.x ? 1 : -1;
    if (k.timer <= 0) {
      k.carrying = false;
      build.stage++;
      const col = Math.max(0, Math.min(W - 1, build.x | 0));
      impactPuff(build.x, H - drifts[col] - H * 0.03, 4);
      if (build.stage >= build.patches) {
        kids.forEach((kk, ii) => {
          kk.state = "admire";
          kk.timer = 3;
          kk.carrying = false;
          kk.goalX = build.x + (ii === 0 ? -1 : 1) * 2.6 * u;
        });
      } else {
        k.state = "toPile";
        k.goalX = pickPileSpot();
      }
    }
  } else if (k.state === "admire") {
    k.timer -= dt;
    moveKid(k, k.goalX, speed, dt);
    if (k.timer <= 0 && i === 0) {
      // the snowman is done: another one, or back to the fight
      if (Math.random() < 0.5) {
        startBuild();
      } else {
        build.mode = "fight";
        build.modeTimer = rand(14, 26);
        build.throws = 0;
        build.throwsGoal = randInt(4, 8);
        ball.state = "held";
        ball.owner = Math.random() < 0.5 ? 0 : 1;
        kids.forEach((kk, ii) => {
          kk.state = "wander";
          kk.timer = rand(0.5, 1.5);
          kk.goalX = kk.x;
          kk.throwIn = rand(1, 2.5) + ii;
        });
      }
    }
  }
}

function updateFight(dt) {
  const u = kidU();
  const speed = KID_SPEED();

  if (build.mode === "fight") {
    build.modeTimer -= dt;
    if (build.modeTimer <= 0 || build.throws >= build.throwsGoal) startBuild();
  }

  kids.forEach((k, i) => {
    if (build.mode === "build") updateKidBuild(k, i, dt, speed, u);
    else updateKidFight(k, i, kids[1 - i], dt, speed, u);
  });

  if (build.mode !== "fight") return;

  if (ball.state === "flying") {
    ball.t += dt / ball.T;
    if (ball.t >= 1) {
      ball.t = 1;
      if (ball.hitSanta) {
        impactPuff(ball.to.x, ball.to.y, 8);
        ball.x = ball.to.x;
        ball.y = ball.to.y;
        ball.state = "falling";
      } else {
        const col = Math.max(0, Math.min(W - 1, ball.to.x | 0));
        ball.x = ball.to.x;
        ball.y = H - drifts[col] - u * 0.3;
        ball.state = "landed";
        impactPuff(ball.x, ball.y, 6);
        clearPulse(ball.x);
      }
    }
  } else if (ball.state === "falling") {
    ball.y += H * 0.6 * dt;
    const col = Math.max(0, Math.min(W - 1, ball.x | 0));
    if (ball.y >= H - drifts[col] - u * 0.3) {
      ball.y = H - drifts[col] - u * 0.3;
      ball.state = "landed";
      impactPuff(ball.x, ball.y, 4);
      clearPulse(ball.x);
    }
  }

  if (ball.state === "landed") {
    const d0 = Math.abs(kids[0].x - ball.x);
    const d1 = Math.abs(kids[1].x - ball.x);
    const chaser = d0 <= d1 ? 0 : 1;
    if (kids[chaser].state !== "chase" && kids[chaser].state !== "collect") {
      kids[chaser].state = "chase";
    }
  }
}

function drawBall(c) {
  if (build.mode !== "fight") return;
  const u = kidU();
  let bx, by;
  if (ball.state === "held") {
    const k = kids[ball.owner];
    const hp = k.state === "windup"
      ? handPos(k.x, k.dir, "throw")
      : { x: k.x - k.dir * 1.0 * u, y: H - 3.4 * u };
    bx = hp.x; by = hp.y;
  } else if (ball.state === "flying") {
    bx = ball.from.x + (ball.to.x - ball.from.x) * ball.t;
    by = ball.from.y + (ball.to.y - ball.from.y) * ball.t - Math.sin(Math.PI * ball.t) * H * 0.02;
  } else {
    bx = ball.x; by = ball.y;
  }
  c.fillStyle = "#ffffff";
  c.beginPath(); c.arc(bx, by, u * 0.45, 0, Math.PI * 2); c.fill();
  c.fillStyle = "rgba(200,215,235,0.6)";
  c.beginPath(); c.arc(bx + u * 0.12, by + u * 0.12, u * 0.28, 0, Math.PI * 2); c.fill();
}

function drawFight(c, t, dt) {
  updateFight(dt);
  clearSnowZone(dt);
  drawBuildSnowman(c);

  const u = kidU();
  kids.forEach((k) => {
    let pose = "walk";
    if (k.state === "windup") pose = "throw";
    else if (k.state === "collect" || k.state === "carry" || k.state === "addPatch") pose = "catch";
    drawKid(c, k.x, k.dir, k.coat, k.hat, pose, k.walk, k.moving);
    if (k.carrying) {
      const hp = handPos(k.x, k.dir, "catch");
      c.fillStyle = "#ffffff";
      c.beginPath();
      c.arc(hp.x + k.dir * u * 0.3, hp.y, u * 0.4, 0, Math.PI * 2);
      c.fill();
    }
  });
  drawBall(c);

  // impact puffs
  for (let i = puffs.length - 1; i >= 0; i--) {
    const p = puffs[i];
    p.vy += 130 * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.life -= dt * 1.5;
    if (p.life <= 0) { puffs.splice(i, 1); continue; }
    c.globalAlpha = p.life * 0.8;
    c.fillStyle = "#ffffff";
    c.beginPath();
    c.arc(p.x, p.y, 1.5 + p.life * 2, 0, Math.PI * 2);
    c.fill();
  }
  c.globalAlpha = 1;
}

// --- santa on the fly ---
const santa = { x: -130, dir: 1, yBase: 0, speed: 80, phase: 0, trail: [], lastTrail: 0 };

function resetSanta() {
  santa.dir = Math.random() < 0.5 ? 1 : -1;
  santa.x = santa.dir > 0 ? -130 : W + 130;
  santa.yBase = H * (0.16 + Math.random() * 0.3);
  santa.speed = 60 + Math.random() * 70;
  santa.phase = rand(0, Math.PI * 2);
  santa.trail = [];
}

function santaY(t) {
  return santa.yBase + Math.sin(t * 0.0011 + santa.phase) * 30;
}

function updateSanta(t, dt) {
  santa.x += santa.dir * santa.speed * dt;
  if ((santa.dir > 0 && santa.x > W + 150) || (santa.dir < 0 && santa.x < -150)) resetSanta();
  if (t - santa.lastTrail > 90) {
    santa.trail.push({ x: santa.x - santa.dir * 34, y: santaY(t) + 6, life: 1 });
    santa.lastTrail = t;
    if (santa.trail.length > 16) santa.trail.shift();
  }
  for (const p of santa.trail) p.life -= dt * 0.55;
  santa.trail = santa.trail.filter((p) => p.life > 0);
}

function drawReindeer(c, x, y, t, nose) {
  c.save();
  c.translate(x, y);
  const kick = Math.sin(t * 0.01) * 2;
  c.fillStyle = "#7c4a2d";
  c.beginPath(); c.ellipse(0, 0, 7, 3.5, 0, 0, Math.PI * 2); c.fill();
  c.beginPath(); c.arc(7, -3, 2.6, 0, Math.PI * 2); c.fill();
  if (nose) {
    c.fillStyle = "#ef4444";
    c.beginPath(); c.arc(9.4, -2.6, 1.3, 0, Math.PI * 2); c.fill();
  }
  c.strokeStyle = "#5b3a24";
  c.lineWidth = 1.2;
  c.beginPath();
  c.moveTo(6, -5); c.lineTo(4, -10);
  c.moveTo(5, -8); c.lineTo(2.5, -9.5);
  c.moveTo(8, -5); c.lineTo(9, -10);
  c.moveTo(8.5, -8); c.lineTo(11, -9.5);
  c.stroke();
  c.beginPath();
  c.moveTo(-4, 3); c.lineTo(-6, 8 + kick);
  c.moveTo(4, 3); c.lineTo(6, 8 - kick);
  c.moveTo(-7, -1); c.lineTo(-9, -3);
  c.stroke();
  c.restore();
}

function drawSanta(c, t) {
  // sparkle trail
  for (const p of santa.trail) {
    ctx.globalAlpha = p.life * 0.5;
    ctx.fillStyle = "#fde68a";
    ctx.beginPath();
    ctx.arc(p.x, p.y, 1.2 + p.life * 1.6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  const y = santaY(t);
  const s = Math.max(0.8, Math.min(1.4, H / 700));

  c.save();
  c.translate(santa.x, y);
  c.scale(santa.dir * s, s); // mirror to face the direction of travel
  c.rotate(Math.sin(t * 0.0011 + santa.phase) * 0.05); // gentle rocking

  // reins
  c.strokeStyle = "rgba(120,85,55,0.9)";
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(-6, 2); c.lineTo(34, -2);
  c.moveTo(-6, 4); c.lineTo(34, 2);
  c.stroke();

  drawReindeer(c, 38, -2, t, false);
  drawReindeer(c, 52, 3, t + 900, true); // leader with Rudolph's nose

  // sleigh
  c.fillStyle = "#b91c1c";
  c.beginPath();
  c.moveTo(-26, 0);
  c.quadraticCurveTo(-30, 10, -18, 12);
  c.lineTo(2, 12);
  c.quadraticCurveTo(8, 12, 8, 6);
  c.lineTo(8, 0);
  c.closePath();
  c.fill();
  c.strokeStyle = "#fbbf24";
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(-28, 14);
  c.quadraticCurveTo(-20, 18, -8, 16);
  c.lineTo(6, 16);
  c.stroke();

  // santa: suit, belt, face, beard, hat
  c.fillStyle = "#dc2626";
  c.beginPath(); c.ellipse(-12, 2, 6, 7, 0, 0, Math.PI * 2); c.fill();
  c.fillStyle = "#111827";
  c.fillRect(-18, 3, 12, 2.5);
  c.fillStyle = "#fde8d0";
  c.beginPath(); c.arc(-12, -7, 4, 0, Math.PI * 2); c.fill();
  c.fillStyle = "#ffffff";
  c.beginPath(); c.arc(-12, -4.5, 3.4, 0, Math.PI); c.fill();
  c.fillStyle = "#dc2626";
  c.beginPath();
  c.moveTo(-16, -9); c.lineTo(-8, -9); c.lineTo(-14, -16); c.closePath(); c.fill();
  c.fillStyle = "#ffffff";
  c.beginPath(); c.arc(-14, -16, 1.8, 0, Math.PI * 2); c.fill();
  c.fillRect(-17, -10.5, 10, 2);

  // waving arm
  const wave = Math.sin(t * 0.006) * 0.45;
  c.save();
  c.translate(-9, -3);
  c.rotate(-0.5 + wave);
  c.strokeStyle = "#dc2626";
  c.lineWidth = 2.5;
  c.lineCap = "round";
  c.beginPath(); c.moveTo(0, 0); c.lineTo(7, -4); c.stroke();
  c.fillStyle = "#fde8d0";
  c.beginPath(); c.arc(8, -4.5, 2, 0, Math.PI * 2); c.fill();
  c.restore();

  c.restore();
}

function rebuildScene() {
  W = canvas.width = window.innerWidth;
  H = canvas.height = window.innerHeight;

  bg = document.createElement("canvas");
  bg.width = W; bg.height = H;
  bgCtx = bg.getContext("2d");
  drawSky(bgCtx);

  const mask = document.createElement("canvas");
  mask.width = W; mask.height = H;
  const maskCtx = mask.getContext("2d");
  maskCtx.font = getURLParameter("font") || getFont();
  const lineHeight = parseInt(getURLParameter("line-height"), 10) || getLineHeight();
  messageLineHeight = lineHeight;
  fillTextMultiLine(maskCtx, getURLParameter("message") || "Wishing you joy, warmth, and a Merry Christmas!",
    W * 0.2, H * 0.2, W * 0.6, lineHeight);
  maskData = maskCtx.getImageData(0, 0, W, H).data;

  // per-column text top, so oversized piles can slump
  letterTop = new Float32Array(W);
  letterTop.fill(H);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) {
      if (maskData[(y * W + x) * 4 + 3] > 40) { letterTop[x] = y; break; }
    }
  }

  pile = document.createElement("canvas");
  pile.width = W; pile.height = H;
  pileCtx = pile.getContext("2d");

  buildTreeCanvas();
  resetSanta();
  resetFight();

  drifts = new Float32Array(W);
  textTop = new Float32Array(W);
  textTop.fill(H);
  initStars();
  initFlakes();
}

function maskHit(x, y) {
  x |= 0; y |= 0;
  if (x < 0 || x >= W || y < 0 || y >= H) return false;
  return maskData[(y * W + x) * 4 + 3] > 40;
}

// stamp a soft snow blob onto the pile layer
function stamp(x, y, size) {
  const s = size * FLAKE_SCALE;
  const yy = y + size * 0.35; // push the solid core onto the surface
  pileCtx.globalAlpha = 0.9;
  pileCtx.drawImage(pileSprite, x - s / 2, yy - s / 2, s, s);
  const o = size * 0.9;
  pileCtx.globalAlpha = 0.4;
  pileCtx.drawImage(pileSprite, x - o - s * 0.25, yy - s * 0.25, s * 0.5, s * 0.5);
  pileCtx.drawImage(pileSprite, x + o - s * 0.25, yy - s * 0.25, s * 0.5, s * 0.5);
  pileCtx.globalAlpha = 1;
}

function randInt(n) { return Math.floor(Math.random() * n); }

// snow settles into hollows: filled voids get stamped so the surface stays continuous
function settleDrifts() {
  for (let i = 0; i < 60; i++) {
    const x = 1 + randInt(W - 2);
    const avg = (drifts[x - 1] + drifts[x + 1]) / 2;
    if (avg > drifts[x] + 0.3) {
      const d = Math.min(drifts[x] + (avg - drifts[x]) * 0.12, H * 0.16);
      stamp(x, H - d - 1, rand(1, 2.2));
      drifts[x] = d;
    }
  }
}

function settleTextTops() {
  // cap the fill rise so a line never bridges down to the next one
  const maxRise = Math.max(8, messageLineHeight * 0.22);
  for (let i = 0; i < 60; i++) {
    const x = 1 + randInt(W - 2);
    if (textTop[x] >= H) continue;
    const lHas = textTop[x - 1] < H;
    const rHas = textTop[x + 1] < H;
    let target = textTop[x];
    if (lHas && rHas) target = Math.max(textTop[x - 1], textTop[x + 1]);
    else if (lHas) target = textTop[x - 1];
    else if (rHas) target = textTop[x + 1];
    const rise = textTop[x] - target;
    if (rise > 0.3 && rise < maxRise) {
      const filled = textTop[x] - rise * 0.12;
      stamp(x, filled, rand(1, 2.2));
      textTop[x] = filled;
    }
  }
}

let last = 0;
function loop(now) {
  const dt = Math.min((now - last) / 1000, 0.05) || 0.016;
  last = now;
  const t = now;

  ctx.drawImage(bg, 0, 0);

  // twinkling stars
  for (const s of stars) {
    const a = s.base * (0.6 + 0.4 * Math.sin(t * s.speed + s.phase));
    ctx.globalAlpha = Math.max(a, 0.05);
    ctx.fillStyle = "#dfe8ff";
    ctx.fillRect(s.x, s.y, s.r, s.r);
  }
  ctx.globalAlpha = 1;

  ctx.drawImage(pile, 0, 0);
  ctx.drawImage(treeCanvas, 0, 0);
  drawFight(ctx, t, dt);
  updateSanta(t, dt);
  drawSanta(ctx, t);

  const wind = Math.sin(t * 0.00025) * 1.1 + Math.sin(t * 0.00011) * 0.5;

  for (let i = 0; i < flakes.length; i++) {
    const f = flakes[i];
    f.y += f.speed * dt;
    let vx = (wind + Math.sin(t * 0.001 + f.phase) * f.sway) * 30 * dt;

    // mouse repulsion
    const dx = f.x - mouse.x, dy = f.y - mouse.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < 8100) {
      const d = Math.sqrt(d2) || 1;
      vx += (dx / d) * (1 - d / 90) * 70 * dt;
      f.y -= (dy / d) * (1 - d / 90) * 25 * dt;
    }

    f.x += vx;
    if (f.x < -10) f.x += W + 20;
    if (f.x > W + 10) f.x -= W + 20;

    // land on text or on the ground drifts
    if (maskHit(f.x, f.y + f.size)) {
      const col = Math.max(0, Math.min(W - 1, f.x | 0));
      const lTop = col > 0 ? textTop[col - 1] : H;
      const rTop = col < W - 1 ? textTop[col + 1] : H;
      if (f.slideDir === 0) {
        if (lTop > f.y + 2 && lTop >= rTop) f.slideDir = -1;       // slope down-left
        else if (rTop > f.y + 2) f.slideDir = 1;                    // slope down-right
        else {
          const leftFree = !maskHit(f.x - 1, f.y + f.size);
          const rightFree = !maskHit(f.x + 1, f.y + f.size);
          f.slideDir = rightFree ? (wind >= 0 ? 1 : (leftFree ? -1 : 0)) : leftFree ? -1 : 0;
        }
      }
      const dir = f.slideDir;
      if (dir !== 0 && !maskHit(f.x + dir, f.y + f.size)) {
        f.x += dir; // slide down the slope / along the side of the letter
      } else if (dir !== 0 && !maskHit(f.x - dir, f.y + f.size)) {
        f.x -= dir;
        f.slideDir = -dir;
      } else {
        // resting on top → accumulate
        stamp(f.x, f.y, f.size);
        textTop[col] = Math.min(textTop[col], f.y);
        flakes[i] = makeFlake(f.layer, -rand(5, 60));
        continue;
      }
    } else {
      const col = f.x | 0;
      if (col >= 0 && col < W && f.y + f.size >= H - drifts[col]) {
        const l = drifts[Math.max(col - 1, 0)];
        const r = drifts[Math.min(col + 1, W - 1)];
        if (drifts[col] > 2 && l < drifts[col] - 2) {
          f.x -= 1; // slide down the slope
        } else if (drifts[col] > 2 && r < drifts[col] - 2) {
          f.x += 1;
        } else {
          stamp(f.x, H - drifts[col] - f.size, f.size);
          const grow = f.size * FLAKE_SCALE;
          drifts[col] = Math.min(drifts[col] + grow, H * 0.16);
          if (col > 0) drifts[col - 1] = Math.min(drifts[col - 1] + grow * 0.5, H * 0.16);
          if (col < W - 1) drifts[col + 1] = Math.min(drifts[col + 1] + grow * 0.5, H * 0.16);
          flakes[i] = makeFlake(f.layer, -rand(5, 60));
          continue;
        }
      }
    }

    const twinkle = 0.75 + 0.25 * Math.sin(t * 0.003 + f.phase * 7);
    ctx.globalAlpha = f.alpha * twinkle;
    const s = f.size * FLAKE_SCALE;
    ctx.drawImage(f.crystal ? crystalSprite : f.sprite, f.x - s / 2, f.y - s / 2, s, s);
  }
  ctx.globalAlpha = 1;

  settleDrifts();
  settleTextTops();
  collapseText();
  requestAnimationFrame(loop);
}

window.addEventListener("resize", rebuildScene);
canvas.addEventListener("mousemove", (e) => { mouse.x = e.clientX; mouse.y = e.clientY; });
canvas.addEventListener("mouseleave", () => { mouse.x = -9999; mouse.y = -9999; });

document.addEventListener("DOMContentLoaded", () => {
  const start = () => {
    rebuildScene();
    requestAnimationFrame(loop);
  };
  // wait for the christmas font so the first paint uses it
  if (document.fonts && document.fonts.load) {
    document.fonts.load("700 70px 'Mountains of Christmas'").then(start, start);
  } else {
    start();
  }
});