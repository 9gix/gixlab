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
let treeLights = []; // light positions for the blinking overlay
let drifts;         // ground snow heightfield, drifts[x] = px from bottom
let packed;         // packed (walked-on) snow per column — the part that never decays
let textTop;        // top y of snow accumulated on the message text per column
let letterTop;      // topmost text pixel y per column (for pile-height cap)
let letterSegs;     // per-column list of [top, bottom] glyph runs — a snow cap sits on each
let textSig = NaN;  // signature of textTop — caps are only redrawn when it changes
let textBounds;     // bounding box of the message text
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
const FLAKE_SCALE = 2.6;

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
  fillTextMultiLine(c, message, W * 0.2, H * 0.2, W * 0.6, lineHeight);
}

function drawSky(c) {
  const g = c.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, "#0a1030");
  g.addColorStop(0.55, "#070b1e");
  g.addColorStop(1, "#04060f");
  c.fillStyle = g;
  c.fillRect(0, 0, W, H);

  // faint snow-dusted ground line so cleared patches don't read as a void
  const gg = c.createLinearGradient(0, H - 16, 0, H);
  gg.addColorStop(0, "rgba(206,218,242,0)");
  gg.addColorStop(1, "rgba(206,218,242,0.18)");
  c.fillStyle = gg;
  c.fillRect(0, H - 16, W, 16);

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
  treeLights = [];
  const th = H * 0.2;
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
      treeLights.push({ x: p.x, y: p.y, col, phase: rand(0, Math.PI * 2), speed: rand(1.6, 4.6) });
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

// blinking overlay for the pre-rendered tree lights
function drawTreeLights(c, t) {
  for (const L of treeLights) {
    const tw = 0.5 + 0.5 * Math.sin(t * 0.001 * L.speed + L.phase);
    const a = 0.12 + 0.88 * tw * tw;
    c.globalAlpha = a * 0.4;
    c.fillStyle = L.col;
    c.beginPath(); c.arc(L.x, L.y, 4.5, 0, Math.PI * 2); c.fill();
    c.globalAlpha = a;
    c.beginPath(); c.arc(L.x, L.y, 1.6, 0, Math.PI * 2); c.fill();
  }
  // soft pulsing halo around the star
  const th = H * 0.2, cx = W * 0.5, sy = H - th;
  const p = 0.6 + 0.4 * Math.sin(t * 0.0016);
  const g = c.createRadialGradient(cx, sy, 0, cx, sy, 26);
  g.addColorStop(0, "rgba(255,220,120," + (0.35 * p).toFixed(3) + ")");
  g.addColorStop(1, "rgba(255,220,120,0)");
  c.globalAlpha = 1;
  c.fillStyle = g;
  c.fillRect(cx - 26, sy - 26, 52, 52);
  c.globalAlpha = 1;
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
  const th = H * 0.2;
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

function drawSnowFigure(c, x, baseY, R, decorate, pb, pm, ph, dec) {
  const B = pb === undefined ? 1 : Math.min(1, Math.max(0, pb));
  const M = pm === undefined ? 1 : Math.min(1, Math.max(0, pm));
  const Hg = ph === undefined ? 1 : Math.min(1, Math.max(0, ph));
  c.fillStyle = "#f4f7fc";
  const full = B >= 1 && M >= 1 && Hg >= 1;
  let rb = R;
  if (full) {
    // finished snowmen: the classic layout
    c.beginPath(); c.arc(x, baseY - R, R, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.arc(x, baseY - R * 2.55, R * 0.72, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.arc(x, baseY - R * 3.85, R * 0.5, 0, Math.PI * 2); c.fill();
  } else {
    // growing snowman: each ball swells in place, stacked on the one below
    if (B > 0) {
      rb = R * (0.1 + 0.9 * B);
      c.beginPath(); c.arc(x, baseY - rb, rb, 0, Math.PI * 2); c.fill();
      if (M > 0) {
        const rm = R * 0.72 * (0.15 + 0.85 * M);
        const midY = baseY - 2 * rb - 0.76 * rm;
        c.beginPath(); c.arc(x, midY, rm, 0, Math.PI * 2); c.fill();
        if (Hg > 0) {
          const rh = R * 0.5 * (0.15 + 0.85 * Hg);
          const headY = midY - rm - 0.84 * rh;
          c.beginPath(); c.arc(x, headY, rh, 0, Math.PI * 2); c.fill();
        }
      }
    }
  }
  // soft shading on the underside
  c.fillStyle = "rgba(185,200,228,0.35)";
  c.beginPath(); c.ellipse(x, baseY - rb * 0.35, rb * 0.85, rb * 0.4, 0, 0, Math.PI); c.fill();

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
    c.arc(x + i * R * 0.1, baseY - R * 3.72 - Math.abs(i) * R * 0.045, R * 0.04, 0, Math.PI * 2);
    c.fill();
  }
  const btnYs = dec && dec.buttons === 3 ? [-1.95, -2.35, -2.75] : [-2.3, -2.72];
  btnYs.forEach((by) => {
    c.beginPath(); c.arc(x, baseY - R * by, R * 0.07, 0, Math.PI * 2); c.fill();
  });

  // carrot nose
  c.fillStyle = "#f97316";
  c.beginPath();
  c.moveTo(x, baseY - R * 3.88);
  c.lineTo(x + R * 0.52, baseY - R * 3.8);
  c.lineTo(x, baseY - R * 3.74);
  c.closePath();
  c.fill();

  // scarf
  c.strokeStyle = dec && dec.scarf ? dec.scarf : "#dc2626";
  c.lineWidth = R * 0.22;
  c.beginPath();
  c.moveTo(x - R * 0.45, baseY - R * 3.42);
  c.quadraticCurveTo(x, baseY - R * 3.26, x + R * 0.45, baseY - R * 3.42);
  c.stroke();
  c.beginPath();
  c.moveTo(x + R * 0.3, baseY - R * 3.34);
  c.lineTo(x + R * 0.44, baseY - R * 2.88);
  c.stroke();

  // hat: santa hat, top hat, or party hat
  const hatType = dec ? dec.hat : 0;
  if (hatType === 1) {
    // top hat
    c.fillStyle = "#1f2937";
    c.fillRect(x - R * 0.55, baseY - R * 4.34, R * 1.1, R * 0.14);
    c.fillRect(x - R * 0.34, baseY - R * 5.06, R * 0.68, R * 0.76);
    c.fillStyle = "#dc2626";
    c.fillRect(x - R * 0.34, baseY - R * 4.56, R * 0.68, R * 0.16);
  } else if (hatType === 2) {
    // striped party hat
    c.fillStyle = "#22c55e";
    c.beginPath();
    c.moveTo(x - R * 0.4, baseY - R * 4.22);
    c.lineTo(x + R * 0.4, baseY - R * 4.22);
    c.lineTo(x + R * 0.06, baseY - R * 5.0);
    c.closePath();
    c.fill();
    c.fillStyle = "#ef4444";
    c.beginPath();
    c.moveTo(x - R * 0.26, baseY - R * 4.46);
    c.lineTo(x + R * 0.26, baseY - R * 4.46);
    c.lineTo(x + R * 0.17, baseY - R * 4.7);
    c.lineTo(x - R * 0.17, baseY - R * 4.7);
    c.closePath();
    c.fill();
    c.fillStyle = "#fbbf24";
    c.beginPath(); c.arc(x + R * 0.06, baseY - R * 5.06, R * 0.13, 0, Math.PI * 2); c.fill();
  } else {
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
}

// foreground snow bank: the pile hugs the snowman's base instead of lifting it
function drawSnowBank(c, x, baseY, R) {
  const col = Math.max(0, Math.min(W - 1, x | 0));
  let pileH = 0;
  for (let i = Math.max(0, col - 5); i <= Math.min(W - 1, col + 5); i++) {
    if (drifts[i] > pileH) pileH = drifts[i];
  }
  const bankH = Math.min(pileH, R * 0.8);
  if (bankH <= 1.5) return;
  c.fillStyle = "#f4f7fc";
  c.beginPath();
  c.ellipse(x, baseY, R * 1.25, bankH, 0, Math.PI, Math.PI * 2);
  c.fill();
  c.beginPath();
  c.ellipse(x - R * 0.85, baseY, R * 0.5, bankH * 0.6, 0, Math.PI, Math.PI * 2);
  c.fill();
  c.beginPath();
  c.ellipse(x + R * 0.9, baseY, R * 0.45, bankH * 0.55, 0, Math.PI, Math.PI * 2);
  c.fill();
}

function drawSnowman(c, x) {
  drawSnowFigure(c, x, H, H * 0.04, true);
}

function drawBuildSnowman(c, dt) {
  if (build.mode !== "build" || build.snow <= 0) return;
  // growth is driven by the snow amount at hand, eased so each grab swells it
  const pbt = Math.min(1, build.snow / (build.total * 0.55));
  const pmt = Math.min(1, Math.max(0, (build.snow - build.total * 0.55) / (build.total * 0.25)));
  const pht = Math.min(1, Math.max(0, (build.snow - build.total * 0.8) / (build.total * 0.15)));
  build.pb += (pbt - build.pb) * Math.min(1, dt * 5);
  build.pm += (pmt - build.pm) * Math.min(1, dt * 5);
  build.ph += (pht - build.ph) * Math.min(1, dt * 5);
  const R = H * 0.038 * build.sf;
  const baseY = H - R * 0.1; // fixed — the pile surrounds the snowman, it doesn't lift it
  drawSnowFigure(c, build.x, baseY, R, buildPhase() >= 4, build.pb, build.pm, build.ph, build.dec);
  drawSnowBank(c, build.x, baseY, R);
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
      const oldTop = textTop[x];
      textTop[x] += excess * 0.2;
      clearTextStrip(x, oldTop, textTop[x]);
      fillTextColumn(x, textTop[x]);
      stamp(x, textTop[x], rand(1, 2.2));
    }
    // left neighbor is the peak
    const dL = textTop[x] - textTop[x - 1];
    if (textTop[x - 1] < H && dL > maxDiff && dL < rowGap) {
      const move = dL * 0.12;
      const oldTopL = textTop[x - 1];
      textTop[x - 1] += move;
      clearTextStrip(x - 1, oldTopL, textTop[x - 1]);
      fillTextColumn(x - 1, textTop[x - 1]);
      textTop[x] -= move;
      fillTextColumn(x, textTop[x]);
      stamp(x - 0.5, textTop[x], rand(1, 2.2));
    }
    // right neighbor is the peak
    const dR = textTop[x] - textTop[x + 1];
    if (textTop[x + 1] < H && dR > maxDiff && dR < rowGap) {
      const move = dR * 0.12;
      const oldTopR = textTop[x + 1];
      textTop[x + 1] += move;
      clearTextStrip(x + 1, oldTopR, textTop[x + 1]);
      fillTextColumn(x + 1, textTop[x + 1]);
      textTop[x] -= move;
      fillTextColumn(x, textTop[x]);
      stamp(x + 0.5, textTop[x], rand(1, 2.2));
    }
  }
}

// wipe the slumped strip so no snow stays floating between the text lines
function clearTextStrip(x, oldTop, newTop) {
  pileCtx.clearRect(x - 2, oldTop - 4, 4, newTop - oldTop + 5);
}

// stamp overlapping snow down the column so the pile reads solid — no hollow trails
function fillTextColumn(x, topY) {
  const botY = letterTop[x];
  if (botY <= topY + 0.5) return;
  stamp(x, topY, rand(1.6, 2.6));
  for (let y = topY + 3; y < botY; y += 3) {
    stamp(x, y, rand(1.6, 2.6));
  }
}

// gently settle the ridge so the text snow reads as one smooth drift instead
// of a row of spiky landing points; slumps wipe, rises backfill — no hollows
function smoothTextSnow() {
  for (let x = 1; x < W - 1; x++) {
    if (textTop[x] >= H || textTop[x - 1] >= H || textTop[x + 1] >= H) continue;
    const target = (textTop[x - 1] + textTop[x] * 2 + textTop[x + 1]) / 4;
    const diff = target - textTop[x];
    if (Math.abs(diff) < 0.3) continue;
    const oldTop = textTop[x];
    textTop[x] += diff * 0.3;
    if (textTop[x] > oldTop) {
      clearTextStrip(x, oldTop, textTop[x]); // ridge slumped — wipe the strip
    } else {
      for (let y = textTop[x]; y < oldTop; y += 3) stamp(x, y, 1.6 + (x % 3) * 0.25);
    }
    stamp(x, textTop[x], 1.5 + (x % 3) * 0.25);
  }
}

// render the text snow as solid caps that rest ON the letters: a smoothed
// surface (never sinking below a letter top), solid body, soft feathery rim —
// same look as the ground drifts, no sparse streaks or hollow gaps
function drawTextSnow() {
  if (textBounds.x1 <= textBounds.x0) return;
  // only redraw when the snow surface actually moved — otherwise the cached caps stand
  let sig = 0;
  for (let x = textBounds.x0; x <= textBounds.x1; x++) sig += textTop[x] * ((x % 31) + 1);
  if (sig === textSig) return;
  textSig = sig;
  const sm = Float32Array.from(textTop);
  for (let pass = 0; pass < 2; pass++) {
    for (let x = textBounds.x0 + 1; x < textBounds.x1; x++) {
      if (textTop[x] < H && textTop[x - 1] < H && textTop[x + 1] < H) {
        sm[x] = (textTop[x - 1] + textTop[x] * 2 + textTop[x + 1]) / 4;
      }
    }
  }
  let minY = H;
  for (let x = textBounds.x0; x <= textBounds.x1; x++) if (textTop[x] < minY) minY = textTop[x];
  if (minY >= H - 0.5) return; // no snow on the text yet
  if (!letterSegs) return;
  // clear the whole text band once — a per-column 3px clearRect erased the cap
  // the previous column had just drawn, leaving only sparse stubs behind
  pileCtx.clearRect(textBounds.x0 - 4, minY - 24,
    textBounds.x1 - textBounds.x0 + 8, textBounds.y1 + 8 - (minY - 24));
  pileCtx.fillStyle = "rgba(240,246,255,0.96)";
  for (let x = textBounds.x0; x <= textBounds.x1; x++) {
    const segs = letterSegs[x];
    if (!segs || !segs.length) continue;
    for (let s = 0; s < segs.length; s++) {
      const top = segs[s][0];
      const bot = top + 2;
      // topmost glyph uses the smoothed/accumulated surface; lower glyphs get an even dusting
      const surface = s === 0 ? Math.min(sm[x], top - 10) : top - 8;
      if (bot > surface) pileCtx.fillRect(x, surface, 1, bot - surface);
      if (s === 0 && x % 2 === 0) {
        stamp(x, surface, 1.7 + (x % 3) * 0.3); // soft rim on the most visible (top) line
      } else {
        // cheap stepped rim for lower glyphs — avoids ~2700 drawImage calls per frame
        pileCtx.globalAlpha = 0.5;
        pileCtx.fillRect(x, surface - 2, 1, 2);
        pileCtx.globalAlpha = 0.25;
        pileCtx.fillRect(x, surface - 3, 1, 1);
        pileCtx.globalAlpha = 1;
      }
    }
  }
}

// --- the family: snowball fights, snowmen & shoveling ---
const kidU = () => H * 0.012;
const WALK_SPEED = () => H * 0.065; // slightly brisker steps
const puffs = [];
const finishedSnowmen = []; // permanent fixtures, x stored as a W fraction
const sledge = { f: 0.12 }; // permanent sledge, parked at f * W
const playBalls = []; // snowballs Dad lobs for fun
const userBalls = []; // snowballs the viewer hurls from the bottom of the screen
const splats = []; // snow splats when a throw-back hits the screen

const cast = [
  { name: "Eugene",   role: "adult",   scale: 1.35, coat: "#1e3a5f", hat: "#64748b", speed: 0.9,  accuracy: 0.9,  arc: 0.02, initial: "", barrow: true },
  { name: "Alethea",  role: "adult",   scale: 1.25, coat: "#9d174d", hat: "#fbbf24", speed: 0.95, accuracy: 0.6,  arc: 0.06, initial: "" },
  { name: "Antonius", role: "boy",     scale: 0.95, coat: "#2563eb", hat: "#fbbf24", speed: 1.25, accuracy: 0.25, arc: 0.02, initial: "A" },
  { name: "Emery",    role: "toddler", scale: 0.6,  coat: "#ec4899", hat: "#4ade80", speed: 0.55, accuracy: 0.15, arc: 0.015, initial: "E" },
];
cast.forEach((ch) => {
  ch.x = 0; ch.dir = 1; ch.state = "wander"; ch.timer = 0; ch.goalX = 0;
  ch.walk = 0; ch.throwIn = 0; ch.moving = false; ch.carrying = false;
  ch.jumpT = 0; ch.shovelPhase = 0; ch.patT = 0; ch.aimAt = -1; ch.carryAmount = 0; ch.load = 0; ch.pendingThrowBack = null;
});

const ball = { state: "held", owner: 2, x: 0, y: 0, t: 0, T: 0.9, r: 0.45, arc: 0.02, thrower: 2, aimAt: -1, volleys: 0, from: { x: 0, y: 0 }, to: { x: 0, y: 0 }, hitSanta: false };
const SNOW_TOTAL = 9000; // snow units for a full-size snowman
const build = { mode: "fight", modeTimer: 18, throws: 0, throwsGoal: 6, x: 0, snow: 0, total: SNOW_TOTAL, sf: 1, pb: 0, pm: 0, ph: 0, dec: null, breakActive: false, breakT: 18, breakDur: 0 };

function isFight() { return build.mode === "fight" || build.breakActive; }

function haulingSledge() {
  const s = cast[0].state;
  return s === "fetchSledge" || s === "toBarrowSpot" || s === "loadBarrow" || s === "pushBarrow" || s === "dumpBarrow";
}

// the most distant meaningful pile — Eugene hauls the far snow in
function pickHaulSpot() {
  const [lo, hi] = kidBounds();
  // haul from the highest pile (not the furthest) — skip the construction site itself
  let best = -1, bd = -1;
  for (let i = 1; i < W - 1; i++) {
    if (drifts[i] <= 4) continue;
    if (Math.abs(i - build.x) < W * 0.08) continue;
    if (drifts[i] > bd) { bd = drifts[i]; best = i; }
  }
  if (best < 0) {
    for (let i = 1; i < W - 1; i++) {
      if (drifts[i] > bd) { bd = drifts[i]; best = i; }
    }
  }
  // clamp to reachable ground — watch the edge
  return best >= 0 ? Math.max(lo, Math.min(hi, best)) : rand(lo + 10, hi - 10);
}

function kidBounds() {
  return [H * 0.05, W - H * 0.05];
}

function baseYOf(ch) {
  return ch.baseYS; // smoothed surface — no jagged column-to-column bouncing
}

// average drift under the feet — smooths the jagged column-to-column steps
function windowDrift(x) {
  const w = 3;
  const c0 = Math.max(0, (x - w) | 0);
  const c1 = Math.min(W - 1, (x + w) | 0);
  let sum = 0, n = 0;
  for (let i = c0; i <= c1; i++) { sum += drifts[i]; n++; }
  return n ? sum / n : 0;
}

function resetFight() {
  const xs = [0.22, 0.78, 0.58, 0.66];
  const dirs = [1, -1, 1, -1];
  cast.forEach((ch, i) => {
    ch.x = W * xs[i];
    ch.dir = dirs[i];
    ch.state = "wander";
    ch.timer = rand(0.5, 1.5);
    ch.goalX = ch.x;
    ch.walk = 0;
    ch.moving = false;
    ch.carrying = false;
    ch.jumpT = 0;
    ch.baseYS = H;
    ch.aimAt = -1;
    ch.load = 0;
    ch.pendingThrowBack = null;
    ch.throwIn = rand(0.8, 2) + i * 0.7;
  });
  ball.state = "held";
  ball.owner = 2; // Antonius is eager
  ball.aimAt = -1;
  ball.volleys = 0;
  build.mode = "fight";
  build.modeTimer = rand(14, 26);
  build.throws = 0;
  build.throwsGoal = randInt(4, 8);
  puffs.length = 0;
}

function nearestOther(ch) {
  let best = cast[0], bd = Infinity;
  cast.forEach((o) => {
    if (o !== ch) {
      const d = Math.abs(o.x - ch.x);
      if (d < bd) { bd = d; best = o; }
    }
  });
  return best;
}

// snowmen need clear land: no drift, away from tree, static snowman and finished ones
function pickClearSpot() {
  const cx = W * 0.5;
  const tw = H * 0.21;
  for (let i = 0; i < 20; i++) {
    const x = rand(W * 0.06, W * 0.94);
    const col = Math.max(0, Math.min(W - 1, x | 0));
    if (drifts[col] > 1.5) continue;
    if (Math.abs(x - cx) < tw * 0.85) continue;
    if (Math.abs(x - snowmanX()) < H * 0.09) continue;
    let ok = true;
    finishedSnowmen.forEach((s) => { if (Math.abs(x - s.f * W) < H * 0.1) ok = false; });
    if (ok) return x;
  }
  return W * 0.15;
}

function pickPileSpot(fromX) {
  // nearest meaningful pile first — no wasted trekking across the scene
  const [lo, hi] = kidBounds();
  let best = -1, bd = Infinity;
  for (let i = 1; i < W - 1; i++) {
    if (drifts[i] <= 4) continue;
    const d = Math.abs(i - fromX);
    if (d < bd) { bd = d; best = i; }
  }
  // clamp to reachable ground so nobody stalls at the edge
  return best >= 0 ? Math.max(lo, Math.min(hi, best)) : rand(lo + 10, hi - 10);
}

// growth phases follow the snow amount: belly → top belly → head → decorate
function buildPhase() {
  if (build.snow < build.total * 0.55) return 1;
  if (build.snow < build.total * 0.8) return 2;
  if (build.snow < build.total * 0.95) return 3;
  return 4;
}

function pickShovelSpot() {
  const [lo, hi] = kidBounds();
  // in build mode, shovel near the snowman so the moved pile speeds up building
  if (build.mode === "build") {
    const near = H * 0.12;
    for (let i = 0; i < 8; i++) {
      const x = build.x + rand(-near, near);
      if (x < lo || x > hi) continue;
      const col = Math.max(0, Math.min(W - 1, x | 0));
      if (drifts[col] > 2) return x;
    }
  }
  for (let i = 0; i < 8; i++) {
    const x = rand(lo, hi);
    const col = Math.max(0, Math.min(W - 1, x | 0));
    if (drifts[col] > 2) return x;
  }
  return rand(lo, hi);
}

function startBuild() {
  build.mode = "build";
  build.x = pickClearSpot();
  // various sizes: small, medium, or large
  const sr = Math.random();
  build.sf = sr < 0.3 ? rand(0.5, 0.75) : sr < 0.8 ? rand(0.85, 1.0) : rand(1.05, 1.2);
  build.total = SNOW_TOTAL * build.sf * build.sf;
  build.dec = {
    hat: randInt(3),
    scarf: ["#dc2626", "#16a34a", "#2563eb", "#9333ea", "#ea580c"][randInt(5)],
    buttons: Math.random() < 0.5 ? 2 : 3,
  };
  build.snow = 0;
  build.pb = 0; build.pm = 0; build.ph = 0;
  build.breakActive = false;
  build.breakT = rand(14, 26);
  build.breakDur = 0;
  ball.state = "held";
  ball.owner = 2;
  cast.forEach((ch) => {
    if (ch.barrow && haulingSledge()) return; // Eugene finishes his haul first
    ch.carrying = false;
    ch.timer = 0;
    if (ch.role === "adult") {
      if (ch.barrow && Math.random() < 0.75) {
        ch.state = "fetchSledge";
        ch.goalX = sledge.f * W;
      } else {
        ch.state = "toShovel";
        ch.goalX = pickShovelSpot();
      }
    } else {
      ch.state = "toPile";
      ch.goalX = pickPileSpot(ch.x);
    }
  });
}

function handPos(ch, pose) {
  const u = kidU() * ch.scale;
  const shoulderY = baseYOf(ch) - 4.4 * u;
  return pose === "throw"
    ? { x: ch.x - ch.dir * 1.6 * u, y: shoulderY - 0.9 * u }
    : { x: ch.x + ch.dir * 1.7 * u, y: shoulderY - 0.2 * u };
}

function moveKid(ch, speedMul, dt) {
  const [lo, hi] = kidBounds();
  const speed = WALK_SPEED() * ch.speed * (speedMul || 1);
  const dx = ch.goalX - ch.x;
  if (Math.abs(dx) < 1) { ch.moving = false; return; }
  const step = Math.sign(dx) * Math.min(speed * dt, Math.abs(dx));
  ch.x = Math.max(lo, Math.min(hi, ch.x + step));
  ch.walk += dt * 11 * ch.speed;
  ch.moving = true;
}

function drawSledge(c, x, baseY, dir, u, load) {
  // runners with the front curled up
  c.strokeStyle = "#8b5a2b";
  c.lineWidth = Math.max(1.5, u * 0.13);
  c.lineCap = "round";
  c.beginPath();
  c.moveTo(x - dir * 1.1 * u, baseY - 0.18 * u);
  c.lineTo(x + dir * 1.0 * u, baseY - 0.18 * u);
  c.quadraticCurveTo(x + dir * 1.45 * u, baseY - 0.2 * u, x + dir * 1.5 * u, baseY - 0.7 * u);
  c.stroke();
  // bed
  c.fillStyle = "#a16207";
  c.beginPath();
  c.moveTo(x - dir * 1.05 * u, baseY - 0.4 * u);
  c.lineTo(x + dir * 1.15 * u, baseY - 0.4 * u);
  c.lineTo(x + dir * 1.0 * u, baseY - 0.78 * u);
  c.lineTo(x - dir * 0.95 * u, baseY - 0.78 * u);
  c.closePath();
  c.fill();
  // snow load
  if (load > 0) {
    const ls = 0.7 + Math.min(1.5, load / 1000) * 0.6; // haul more → a bigger mound
    c.fillStyle = "#f4f7fc";
    c.beginPath();
    c.ellipse(x, baseY - 0.95 * u, 1.0 * u * ls, 0.55 * u * ls, 0, 0, Math.PI * 2);
    c.fill();
  }
}

function drawChar(c, ch, pose) {
  const u = kidU() * ch.scale;
  const baseY = baseYOf(ch);
  const jump = ch.jumpT > 0 ? Math.sin((1 - ch.jumpT / 0.5) * Math.PI) * u * 1.2 : 0;
  const swing = ch.moving ? Math.sin(ch.walk) * 0.7 * u : 0;
  const bob = ch.moving ? Math.abs(Math.sin(ch.walk)) * 0.15 * u : 0;
  const hipY = baseY - 2.4 * u;
  const shoulderY = baseY - 4.4 * u;
  const headY = baseY - 5.6 * u;

  c.save();
  c.translate(ch.x, -bob - jump);
  c.scale(ch.dir, 1);

  if (pose === "sit") {
    // toddler sits in the snow, patting a small pile
    c.translate(0, 0.9 * u);
    c.strokeStyle = "#374151";
    c.lineWidth = u * 0.5;
    c.lineCap = "round";
    c.beginPath();
    c.moveTo(-0.3 * u, hipY); c.lineTo(1.1 * u, hipY + 0.2 * u);
    c.moveTo(0.1 * u, hipY); c.lineTo(1.3 * u, hipY + 0.5 * u);
    c.stroke();
    c.fillStyle = "#1f2937";
    c.beginPath(); c.ellipse(1.2 * u, hipY + 0.3 * u, 0.5 * u, 0.28 * u, 0.2, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.ellipse(1.4 * u, hipY + 0.6 * u, 0.5 * u, 0.28 * u, 0.2, 0, Math.PI * 2); c.fill();
    c.fillStyle = ch.coat;
    c.beginPath(); c.ellipse(0, hipY - 1.0 * u, 1.15 * u, 1.35 * u, 0, 0, Math.PI * 2); c.fill();
    if (ch.initial) {
      c.save();
      c.scale(ch.dir, 1); // un-mirror the letter
      c.fillStyle = "rgba(255,255,255,0.9)";
      c.font = "700 " + Math.round(1.3 * u) + "px 'Segoe UI', system-ui, sans-serif";
      c.textAlign = "center";
      c.fillText(ch.initial, 0, hipY - 0.55 * u);
      c.restore();
    }
    c.fillStyle = "#fde8d0";
    c.beginPath(); c.arc(0, hipY - 2.7 * u, 1.05 * u, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#1f2937";
    c.beginPath(); c.arc(0.35 * u, hipY - 2.85 * u, 0.12 * u, 0, Math.PI * 2); c.fill();
    c.strokeStyle = "#1f2937";
    c.lineWidth = 0.1 * u;
    c.beginPath(); c.arc(0.3 * u, hipY - 2.4 * u, 0.3 * u, 0.2, Math.PI - 0.6); c.stroke();
    c.fillStyle = ch.hat;
    c.beginPath(); c.arc(0, hipY - 2.95 * u, 1.05 * u, Math.PI, 0); c.fill();
    c.fillRect(-1.05 * u, hipY - 3.15 * u, 2.1 * u, 0.35 * u);
    c.beginPath(); c.arc(0, hipY - 4.05 * u, 0.35 * u, 0, Math.PI * 2); c.fill();
    // patting arm
    const pat = Math.sin(ch.walk * 2.2) * 0.45;
    c.strokeStyle = ch.coat;
    c.lineWidth = u * 0.45;
    c.lineCap = "round";
    c.beginPath();
    c.moveTo(0.6 * u, hipY - 1.5 * u);
    c.lineTo(1.3 * u, hipY - 0.9 * u + pat * u);
    c.stroke();
    c.fillStyle = ch.hat;
    c.beginPath(); c.arc(1.35 * u, hipY - 0.85 * u + pat * u, 0.38 * u, 0, Math.PI * 2); c.fill();
  } else {
    // legs + boots, feet planted on the snow surface
    c.strokeStyle = "#374151";
    c.lineWidth = u * 0.5;
    c.lineCap = "round";
    c.beginPath();
    c.moveTo(-0.4 * u, hipY); c.lineTo(-0.4 * u + swing, baseY + bob + jump - 0.3 * u);
    c.moveTo(0.4 * u, hipY); c.lineTo(0.4 * u - swing, baseY + bob + jump - 0.3 * u);
    c.stroke();
    c.fillStyle = "#1f2937";
    c.beginPath(); c.ellipse(-0.4 * u + swing, baseY + bob + jump - 0.15 * u, 0.55 * u, 0.3 * u, 0, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.ellipse(0.4 * u - swing, baseY + bob + jump - 0.15 * u, 0.55 * u, 0.3 * u, 0, 0, Math.PI * 2); c.fill();

    // coat
    c.fillStyle = ch.coat;
    c.beginPath();
    c.ellipse(0, (hipY + shoulderY) / 2, 1.05 * u, (hipY - shoulderY) / 2 + 0.3 * u, 0, 0, Math.PI * 2);
    c.fill();
    if (ch.initial) {
      c.save();
      c.scale(ch.dir, 1); // un-mirror the letter
      c.fillStyle = "rgba(255,255,255,0.9)";
      c.font = "700 " + Math.round(1.3 * u) + "px 'Segoe UI', system-ui, sans-serif";
      c.textAlign = "center";
      c.fillText(ch.initial, 0, (hipY + shoulderY) / 2 + 0.45 * u);
      c.restore();
    }

    // arms + mittens by pose
    c.strokeStyle = ch.coat;
    c.lineWidth = u * 0.45;
    c.beginPath();
    if (pose === "throw") {
      c.moveTo(-0.6 * u, shoulderY + 0.4 * u); c.lineTo(-1.6 * u, shoulderY - 0.9 * u);
      c.moveTo(0.6 * u, shoulderY + 0.4 * u); c.lineTo(1.5 * u, shoulderY + 0.9 * u);
    } else if (pose === "catch" || pose === "barrow") {
      c.moveTo(-0.6 * u, shoulderY + 0.4 * u); c.lineTo(-1.4 * u, shoulderY + 1.0 * u);
      c.moveTo(0.6 * u, shoulderY + 0.4 * u); c.lineTo(1.7 * u, shoulderY - 0.2 * u);
    } else {
      c.moveTo(-0.7 * u, shoulderY + 0.3 * u); c.lineTo(-0.9 * u - swing * 0.5, shoulderY + 1.5 * u);
      c.moveTo(0.7 * u, shoulderY + 0.3 * u); c.lineTo(0.9 * u + swing * 0.5, shoulderY + 1.5 * u);
    }
    c.stroke();
    c.fillStyle = ch.hat;
    if (pose === "throw") {
      c.beginPath(); c.arc(-1.6 * u, shoulderY - 0.9 * u, 0.4 * u, 0, Math.PI * 2); c.fill();
    } else if (pose === "catch" || pose === "barrow") {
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
    c.fillStyle = ch.hat;
    c.beginPath();
    c.arc(0, headY - 0.25 * u, 1.05 * u, Math.PI, 0);
    c.fill();
    c.fillRect(-1.05 * u, headY - 0.45 * u, 2.1 * u, 0.35 * u);
    c.beginPath(); c.arc(0, headY - 1.35 * u, 0.35 * u, 0, Math.PI * 2); c.fill();
  }

  c.restore();

  // snow lip over the boots — feet sunk partially into the pile
  if (pose !== "sit") {
    c.fillStyle = "rgba(244,247,252,0.95)";
    const lipY = baseY + 0.06 * u;
    c.beginPath();
    c.ellipse(ch.x + ch.dir * (-0.4 * u + swing), lipY, 0.8 * u, 0.3 * u, 0, 0, Math.PI * 2);
    c.ellipse(ch.x + ch.dir * (0.4 * u - swing), lipY, 0.8 * u, 0.3 * u, 0, 0, Math.PI * 2);
    c.fill();
  }

  // shovel
  if (pose === "shovel") {
    const sweep = Math.sin(ch.shovelPhase) * 0.5;
    const hx = ch.x + ch.dir * 1.1 * u;
    const hy = shoulderY + 0.6 * u;
    const ex = hx + Math.sin(0.5 + sweep) * 2.4 * u * ch.dir;
    const ey = hy + Math.cos(0.5 + sweep) * 2.4 * u;
    c.strokeStyle = "#8b5a2b";
    c.lineWidth = Math.max(1.5, u * 0.16);
    c.lineCap = "round";
    c.beginPath(); c.moveTo(hx, hy); c.lineTo(ex, ey); c.stroke();
    c.fillStyle = "#9ca3af";
    c.beginPath();
    c.ellipse(ex + ch.dir * 0.15 * u, ey + 0.25 * u, 0.5 * u, 0.32 * u, sweep * ch.dir * 0.5, 0, Math.PI * 2);
    c.fill();
  }

  // sledge Eugene is pulling — it trails behind him
  if (pose === "barrow") {
    const sx = ch.x - ch.dir * 2.4 * u;
    drawSledge(c, sx, baseY, ch.dir, u * 1.5, ch.load);
    // rope from the hands back to the sledge
    c.strokeStyle = "#6b4a2f";
    c.lineWidth = Math.max(1, u * 0.1);
    c.beginPath();
    c.moveTo(ch.x - ch.dir * 0.4 * u, shoulderY + 0.9 * u);
    c.lineTo(sx + ch.dir * 0.9 * u, baseY - 0.55 * u);
    c.stroke();
  }

  // name tag (adults only — the kids wear their initials on the shirt)
  if (!ch.initial) {
    c.font = "600 " + Math.max(9, Math.round(10 * ch.scale)) + "px 'Segoe UI', system-ui, sans-serif";
    c.fillStyle = "rgba(255,255,255,0.4)";
    c.textAlign = "center";
    c.fillText(ch.name, ch.x, baseY - 7.8 * u - jump);
  }
}

function impactPuff(x, y, n) {
  for (let i = 0; i < (n || 6); i++) {
    puffs.push({ x, y, vx: rand(-35, 35), vy: rand(-55, -15), life: 1 });
  }
}

function clearPulse(x, r, power) {
  const rr = r || kidU() * 3;
  const p = power || 0.85;
  const L = Math.max(1, (x - rr) | 0);
  const R = Math.min(W - 2, (x + rr) | 0);
  let vol = 0;
  for (let i = L; i <= R; i++) {
    const oldD = drifts[i];
    if (oldD <= 0.5) continue;
    const newD = oldD * p;
    pileCtx.clearRect(i - 4, H - oldD - 12, 8, oldD - newD + 13);
    drifts[i] = newD;
    vol += oldD - newD;
  }
  return vol;
}

// pile snow up at x — used by the shovel and the wheelbarrow dump
function depositSnow(x, u, vol) {
  const r = u * 2;
  const c0 = Math.max(1, (x - r) | 0);
  const c1 = Math.min(W - 2, (x + r) | 0);
  const spread = vol / Math.max(1, c1 - c0 + 1);
  for (let i = c0; i <= c1; i++) {
    const add = spread;
    if (add > 0.2) {
      drifts[i] += add;
      stamp(i, H - drifts[i] - 1, rand(1, 2));
      baseBand(i);
    }
  }
  const col = Math.max(0, Math.min(W - 1, x | 0));
  impactPuff(x, H - drifts[col], 4);
}

// the shovel doesn't clear — it moves the pile a few steps ahead
function shovelMove(ch, u) {
  // scrape a wide patch of ground nearly bare and pile it all in one tidy spot
  const r1 = u * 4.5;
  const L = Math.max(1, (ch.x - r1) | 0);
  const Rr = Math.min(W - 2, (ch.x + r1) | 0);
  let vol = 0;
  for (let i = L; i <= Rr; i++) {
    const oldD = drifts[i];
    if (oldD <= 0.5) continue;
    const newD = oldD * 0.12;
    pileCtx.clearRect(i - 2, H - oldD - 12, 5, oldD - newD + 13);
    drifts[i] = newD;
    vol += oldD - newD;
    baseBand(i);
  }
  depositSnow(ch.x + ch.dir * u * 2.6, u, vol);
}

// the word buried under snow? then everyone targets santa to get it cleared
function santaChance() {
  let pile = 0, n = 0;
  for (let x = textBounds.x0; x <= textBounds.x1; x++) {
    if (textTop[x] < H) { pile += letterTop[x] - textTop[x]; n++; }
  }
  if (!n) return 0.25;
  const ratio = pile / n / (H * 0.025);
  return 0.25 + 0.6 * Math.min(1, ratio);
}

function releaseBall(ch, i) {
  const u = kidU() * ch.scale;
  const [lo, hi] = kidBounds();
  let targetX;
  let toSanta = false;
  let aimChar = -1;
  if (ch.aimAt >= 0 && ch.aimAt !== i) {
    // throw it back at the person who got me — tight and mean
    aimChar = ch.aimAt;
    targetX = cast[aimChar].x + rand(-0.8, 0.8) * u;
    const minD = 3.2 * u + 14;
    if (Math.abs(targetX - ch.x) < minD) {
      const away = cast[aimChar].x >= ch.x ? 1 : -1;
      targetX = Math.max(lo, Math.min(ch.x + away * minD, hi));
    }
  } else if (Math.random() < santaChance() && santa.x > -40 && santa.x < W + 40) {
    targetX = santa.x + santa.dir * 60;
    toSanta = true;
  } else {
    // throw at the nearest person at least minD away — never point-blank
    const minD = 3.2 * u + 14;
    let other = null, od = Infinity;
    cast.forEach((o) => {
      if (o === ch) return;
      const d = Math.abs(o.x - ch.x);
      if (d >= minD && d < od) { od = d; other = o; }
    });
    if (other) {
      aimChar = cast.indexOf(other);
      // adults throw tight, kids throw wide
      const spread = (1.15 - ch.accuracy) * 4.5;
      let offset = rand(-spread, spread) * u;
      if (Math.random() < ch.accuracy) offset = rand(-1, 1) * u;
      targetX = Math.max(lo, Math.min(other.x + offset, hi));
    } else {
      // everyone bunched up — lob it away from the crowd
      aimChar = -1;
      const dir = ch.dir >= 0 ? -1 : 1;
      targetX = Math.max(lo, Math.min(ch.x + dir * rand(minD, minD + 3 * u), hi));
    }
  }
  const col = Math.max(0, Math.min(W - 1, targetX | 0));
  ball.from = handPos(ch, "throw");
  ball.to = toSanta
    ? { x: targetX, y: santa.y }
    : { x: targetX, y: H - drifts[col] - u * 0.4 };
  ball.hitSanta = toSanta;
  ball.aimAt = toSanta ? -1 : aimChar;
  ball.t = 0;
  ball.r = ch.role === "toddler" ? 0.3 : 0.45;
  ball.arc = ch.arc;
  ball.thrower = i;
  ball.T = ch.role === "toddler" ? rand(0.35, 0.5) : ch.arc > 0.04 ? rand(0.75, 1.0) : rand(0.45, 0.65);
  ball.state = "flying";
  if (build.mode === "fight") build.throws++;
  ch.state = "wander";
  ch.timer = rand(0.8, 1.8);
  ch.goalX = ch.x;
  ch.throwIn = rand(1.5, 3);
  ch.aimAt = -1;
}

function updateChar(ch, i, dt) {
  const u = kidU() * ch.scale;
  if (ch.jumpT > 0) ch.jumpT -= dt;
  ch.shovelPhase += dt * 9;

  if (ch.state === "drag") {
    ch.moving = false;
    return; // position and facing are driven by the pointer
  }

  // finished the task? now throw the viewer's snowball back
  if (ch.pendingThrowBack && (ch.state === "wander" || ch.state === "play" || ch.state === "admire" || ch.state === "sit")) {
    ch.pendingThrowBack = null;
    const hp = handPos(ch, "throw");
    throwBackBall(hp.x, hp.y);
    ch.jumpT = 0.5;
  }

  // glide over the drifts instead of bouncing on every column step
  const surfTarget = H - windowDrift(ch.x);
  ch.baseYS += (surfTarget - ch.baseYS) * Math.min(1, dt * 8);

  // stepping compacts the snow slightly (also flattens the jagged steps)
  if (ch.moving) {
    const fw = Math.max(1, u * 0.8);
    const c0 = Math.max(1, (ch.x - fw) | 0);
    const c1 = Math.min(W - 2, (ch.x + fw) | 0);
    for (let i = c0; i <= c1; i++) {
      const oldD = drifts[i];
      if (oldD <= 0.5) continue;
      const newD = Math.max(0, oldD - dt * 7);
      if (newD < oldD) {
        // wipe the whole blob column down to the packed surface, then repack soft
        pileCtx.clearRect(i - 1, H - oldD - 11, 3, oldD - newD + 12);
        drifts[i] = newD;
        packed[i] = newD; // walking packs the snow down — packed snow no longer decays
        stamp(i, H - newD - 1, rand(1.4, 2.4));
      }
    }
  }

  const isHolder = i === ball.owner && ball.state === "held" && isFight();

  // facing
  if (ch.state === "chase" || ball.state === "landed" || ball.state === "falling") {
    ch.dir = ball.x >= ch.x ? 1 : -1;
  } else if (ch.state === "windup" || (ch.state === "collect" && isFight())) {
    const other = nearestOther(ch);
    ch.dir = other.x >= ch.x ? 1 : -1;
  } else {
    ch.dir = ch.goalX >= ch.x ? 1 : -1;
  }

  if (ch.state === "wander") {
    ch.timer -= dt;
    if (ch.timer <= 0) {
      const [lo, hi] = kidBounds();
      if (ch.role === "toddler" && Math.random() < 0.3) {
        // Emery plops down to play in the snow
        ch.state = "sit";
        ch.timer = rand(3, 6);
        ch.goalX = ch.x;
        ch.patT = 0.4;
      } else if ((ch.role === "boy" || ch.role === "toddler") && Math.random() < 0.28 && !haulingSledge() && cast[0].state !== "fetchSledge") {
        // go play on the sledge
        ch.state = "toSledge";
        ch.goalX = sledge.f * W;
      } else if (ch.role === "adult") {
        if (build.mode === "build") {
          if (Math.random() < 0.3) {
            // dad sets the sledge down and plays with the kids
            ch.state = "play";
            ch.playCount = 0;
            ch.playT = rand(0.5, 1);
            ch.goalX = rand(lo, hi);
          } else if (ch.barrow && Math.random() < 0.8) {
            ch.state = "fetchSledge";
            ch.goalX = sledge.f * W;
          } else {
            ch.state = "toShovel";
            ch.goalX = pickShovelSpot();
          }
        } else if (Math.random() < 0.7) {
          ch.state = "toShovel";
          ch.goalX = pickShovelSpot();
        } else {
          ch.goalX = rand(lo, hi);
          ch.timer = rand(2, 4);
        }
      } else {
        ch.goalX = rand(lo, hi);
        ch.timer = rand(2, 4);
      }
    }
    moveKid(ch, 1, dt);
    if (isHolder) {
      ch.throwIn -= dt;
      if (ch.throwIn <= 0) { ch.state = "windup"; ch.timer = 0.2; }
    }
  } else if (ch.state === "windup") {
    ch.timer -= dt;
    ch.moving = false;
    if (ch.timer <= 0) releaseBall(ch, i);
  } else if (ch.state === "chase") {
    ch.goalX = ball.x;
    moveKid(ch, 1.25, dt);
    if (Math.abs(ch.x - ball.x) < 0.8 * u) { ch.state = "collect"; ch.timer = isFight() ? 0.4 : 0.6; }
  } else if (ch.state === "collect") {
    ch.timer -= dt;
    ch.moving = false;
    if (ch.timer <= 0) {
      if (isFight()) {
        // ball in hand → throw it immediately
        ball.state = "held";
        ball.owner = i;
        if (ch.aimAt < 0) ball.volleys = 0;
        ch.state = "windup";
        ch.timer = 0.2;
        clearPulse(ch.x, u * 2, 0.85);
      } else {
        // gathered snow → carry it to the snowman; the grab scales with the phase
        const col = Math.max(0, Math.min(W - 1, ch.x | 0));
        const phase = buildPhase();
        const grab = phase === 1 ? [4.5, 0.7]
          : phase === 2 ? [3.5, 0.75]
          : phase === 3 ? [2.8, 0.8] : [2, 0.85];
        ch.carryAmount = clearPulse(ch.x, u * grab[0], grab[1]);
        impactPuff(ch.x, H - drifts[col] - u, 3);
        ch.carrying = true;
        ch.state = "carry";
        const side = i % 2 === 0 ? -1 : 1;
        ch.goalX = build.x + side * 2.4 * u;
      }
    }
  } else if (ch.state === "toPile") {
    moveKid(ch, 1, dt);
    if (!ch.moving) { ch.state = "collect"; ch.timer = 0.4; }
  } else if (ch.state === "carry") {
    moveKid(ch, 0.9, dt);
    if (!ch.moving) { ch.state = "addPatch"; ch.timer = 0.35; }
  } else if (ch.state === "addPatch") {
    ch.timer -= dt;
    ch.moving = false;
    if (ch.timer <= 0) {
      ch.carrying = false;
      // the snow at hand goes into the snowman — belly first, then top, then head
      build.snow += ch.carryAmount || 0;
      const col = Math.max(0, Math.min(W - 1, build.x | 0));
      impactPuff(build.x, H - drifts[col] - H * 0.03, 4);
      if (build.snow >= build.total) {
        finishedSnowmen.push({ f: build.x / W, s: build.sf, dec: build.dec, tilt: 0, state: "stand", dir: 1, wob: 0, prevL: -1, prevR: -1, grace: 4 }); // permanent fixture from here on
        cast.forEach((kk, ii) => {
          if (kk.role === "adult") return;
          kk.state = "admire";
          kk.timer = 3;
          kk.carrying = false;
          kk.goalX = build.x + (ii === 2 ? -1 : 1) * 2.6 * u;
        });
      } else {
        ch.state = "toPile";
        ch.goalX = pickPileSpot(ch.x);
      }
    }
  } else if (ch.state === "toShovel") {
    moveKid(ch, 1, dt);
    if (!ch.moving) {
      ch.state = "shovel";
      ch.timer = 1.2;
      shovelMove(ch, u);
    }
  } else if (ch.state === "fetchSledge") {
    moveKid(ch, 1, dt);
    if (!ch.moving) {
      // reached the parked sledge — hook up and head for the highest pile
      ch.state = "toBarrowSpot";
      ch.goalX = pickHaulSpot();
    }
  } else if (ch.state === "toBarrowSpot") {
    moveKid(ch, 1, dt);
    if (!ch.moving) {
      // big scoop — the sledge takes a lot
      ch.load = clearPulse(ch.x + ch.dir * 1.8 * u, u * 4.5, 0.5);
      if (ch.load < 150) {
        ch.load = 0;
        ch.state = "wander";
        ch.timer = rand(0.5, 1);
        const [lo2, hi2] = kidBounds();
        ch.goalX = rand(lo2, hi2);
      } else {
        ch.state = "loadBarrow";
        ch.timer = 0.9;
      }
    }
  } else if (ch.state === "loadBarrow") {
    ch.timer -= dt;
    ch.moving = false;
    if (ch.timer <= 0) {
      ch.state = "pushBarrow";
      const side = Math.random() < 0.5 ? -1 : 1;
      ch.goalX = Math.max(H * 0.05, Math.min(W - H * 0.05, build.x + side * rand(2.5, 4.5) * u));
    }
  } else if (ch.state === "pushBarrow") {
    moveKid(ch, 0.55, dt);
    if (!ch.moving) {
      // only unload once the sledge reaches the construction site — no mid-haul drops
      ch.state = "dumpBarrow";
      ch.timer = 0.6;
      depositSnow(ch.x, u, ch.load);
      ch.load = 0;
      sledge.f = ch.x / W; // the sledge stays here
    }
  } else if (ch.state === "dumpBarrow") {
    ch.timer -= dt;
    ch.moving = false;
    if (ch.timer <= 0) {
      ch.state = "wander";
      ch.timer = rand(0.5, 1.2);
      const [lo3, hi3] = kidBounds();
      ch.goalX = rand(lo3, hi3);
    }
  } else if (ch.state === "shovel") {
    ch.timer -= dt;
    ch.moving = false;
    if (ch.timer <= 0) {
      ch.state = "wander";
      ch.timer = rand(0.5, 1.5);
      const [lo, hi] = kidBounds();
      ch.goalX = rand(lo, hi);
    }
  } else if (ch.state === "sit") {
    ch.timer -= dt;
    ch.moving = false;
    ch.walk += dt * 3; // patting animation
    ch.patT -= dt;
    if (ch.patT <= 0) {
      stamp(ch.x + ch.dir * 1.8 * u, baseYOf(ch) - 0.2 * u, rand(1, 2));
      ch.patT = 0.6;
    }
    if (ch.timer <= 0) {
      ch.state = "wander";
      ch.timer = rand(1, 2);
      ch.goalX = ch.x;
    }
  } else if (ch.state === "toSledge") {
    moveKid(ch, 1, dt);
    if (!ch.moving) {
      // find the tallest pile near the sledge — only worth it if it's high
      const reach = kidU() * ch.scale * 12;
      const sx = sledge.f * W;
      let peak = -1, pd = H * 0.03;
      const c0 = Math.max(1, (sx - reach) | 0);
      const c1 = Math.min(W - 2, (sx + reach) | 0);
      for (let i = c0; i <= c1; i++) {
        if (drifts[i] > pd) { pd = drifts[i]; peak = i; }
      }
      if (peak >= 0) {
        ch.state = "toPeak";
        ch.goalX = peak;
      } else {
        ch.state = "wander";
        ch.timer = rand(1, 2);
        const [lo, hi] = kidBounds();
        ch.goalX = rand(lo, hi);
      }
    }
  } else if (ch.state === "toPeak") {
    moveKid(ch, 1, dt);
    if (!ch.moving) {
      // slide down the steeper side
      const col = Math.max(0, Math.min(W - 1, ch.x | 0));
      const dl = drifts[Math.max(0, col - 3)] - drifts[Math.max(0, col - 8)];
      const dr = drifts[Math.min(W - 1, col + 3)] - drifts[Math.min(W - 1, col + 8)];
      ch.state = "slide";
      ch.slideDir = dl > dr ? -1 : 1;
      ch.slideT = 0;
    }
  } else if (ch.state === "slide") {
    ch.slideT += dt;
    const speed = WALK_SPEED() * ch.speed * 2.6;
    ch.x += ch.slideDir * speed * dt;
    ch.x = Math.max(H * 0.05, Math.min(W - H * 0.05, ch.x));
    const col = Math.max(0, Math.min(W - 1, ch.x | 0));
    ch.baseYS = H - drifts[col]; // ride the surface down
    ch.moving = true;
    ch.walk += dt * 7;
    if (drifts[col] < H * 0.02 || ch.slideT > 2.5) {
      sledge.f = ch.x / W; // the sledge stays where it stopped
      impactPuff(ch.x, ch.baseYS, 4);
      ch.state = "wander";
      ch.timer = rand(1, 2);
      ch.moving = false;
      const [lo, hi] = kidBounds();
      ch.goalX = rand(lo, hi);
    }
  } else if (ch.state === "play") {
    ch.moving = moveKid(ch, 1, dt);
    ch.playT -= dt;
    if (ch.playT <= 0) {
      ch.playT = rand(0.9, 1.8);
      // lob a snowball for fun
      const u2 = kidU() * ch.scale;
      const hp = handPos(ch, "throw");
      let tx;
      const r = Math.random();
      if (r < 0.45) {
        const others = cast.filter((o) => o !== ch);
        tx = others[randInt(others.length)].x + rand(-2, 2) * u2;
      } else if (r < 0.7 && santa.x > -40 && santa.x < W + 40) {
        tx = santa.x;
      } else {
        tx = ch.x + ch.dir * rand(2, 5) * u2;
      }
      tx = Math.max(H * 0.05, Math.min(W - H * 0.05, tx));
      const T = rand(0.6, 0.9);
      const ty = H - drifts[Math.max(0, Math.min(W - 1, tx | 0))] - u2 * 0.4;
      playBalls.push({
        x: hp.x, y: hp.y,
        vx: (tx - hp.x) / T,
        vy: (ty - hp.y - 0.5 * 320 * T * T) / T,
        r: Math.max(2.5, u2 * 0.4),
      });
      ch.playCount++;
      if (ch.playCount >= randInt(2, 4)) {
        // done playing — back to work
        if (ch.barrow && Math.random() < 0.7) {
          ch.state = "fetchSledge";
          ch.goalX = sledge.f * W;
        } else {
          ch.state = "toShovel";
          ch.goalX = pickShovelSpot();
        }
      } else {
        const [lo2, hi2] = kidBounds();
        ch.goalX = rand(lo2, hi2);
      }
    }
  } else if (ch.state === "admire") {
    ch.timer -= dt;
    moveKid(ch, 1, dt);
    if (ch.timer <= 0 && i === 2) {
      // the snowman is done: another one, or back to the fight
      if (Math.random() < 0.5) {
        startBuild();
      } else {
        build.mode = "fight";
        build.modeTimer = rand(14, 26);
        build.throws = 0;
        build.throwsGoal = randInt(4, 8);
        ball.state = "held";
        ball.owner = randInt(2, 4);
        cast.forEach((kk, ii) => {
          if (kk.barrow && haulingSledge()) return; // Eugene finishes his haul first
          kk.state = "wander";
          kk.timer = rand(0.5, 1.5);
          kk.goalX = kk.x;
          kk.aimAt = -1;
          kk.throwIn = rand(0.5, 1.5) + ii * 0.5;
        });
        ball.aimAt = -1;
        ball.volleys = 0;
      }
    }
  }
}

function updateFight(dt) {
  if (build.mode === "fight") {
    build.modeTimer -= dt;
    if (build.modeTimer <= 0 || build.throws >= build.throwsGoal) startBuild();
  } else if (build.breakActive) {
    build.breakDur -= dt;
    if (build.breakDur <= 0) endBreak();
  } else {
    build.breakT -= dt;
    if (build.breakT <= 0) {
      const admiring = cast.some((ch) => ch.state === "admire");
      if (admiring) build.breakT = 1; // let them finish admiring first
      else startBreak();
    }
  }

  cast.forEach((ch, i) => updateChar(ch, i, dt));

  if (!isFight()) return;

  if (ball.state === "flying") {
    ball.t += dt / ball.T;
    if (ball.t >= 1) {
      ball.t = 1;
      if (ball.hitSanta) {
        santa.distractT = 2.5; // hit! santa gets distracted and dips toward the text
        impactPuff(ball.to.x, ball.to.y, 8);
        // presents might tumble out of the net
        const nDrops = randInt(5);
        for (let k = 0; k < nDrops; k++) {
          santaDrops.push({
            x: santa.x - santa.dir * rand(28, 58),
            y: santa.y + rand(-2, 8),
            vx: rand(-25, 25) - santa.dir * 15,
            vy: rand(-15, 5),
            col: ["#ef4444", "#4ade80", "#60a5fa", "#fbbf24", "#f472b6", "#a78bfa"][randInt(6)],
            size: rand(4.5, 7.5),
          });
        }
        ball.x = ball.to.x;
        ball.y = ball.to.y;
        ball.state = "falling";
      } else {
        const col = Math.max(0, Math.min(W - 1, ball.to.x | 0));
        ball.x = ball.to.x;
        ball.y = H - drifts[col] - kidU() * 0.3;
        ball.state = "landed";
        impactPuff(ball.x, ball.y, 6);
        clearPulse(ball.x);
        // volley: the hit person throws it back, at least 3 times or until a miss
        const tIdx = ball.aimAt;
        if (tIdx >= 0) {
          const tgt = cast[tIdx];
          if (Math.abs(ball.x - tgt.x) < kidU() * 1.6) {
            ball.volleys++;
            tgt.jumpT = tgt.role === "toddler" ? 0.35 : 0.5;
            if (ball.volleys <= 3) {
              tgt.aimAt = ball.thrower;
              if (tgt.state === "wander") tgt.state = "chase";
            } else {
              tgt.aimAt = -1;
            }
          } else {
            ball.volleys = 0;
            tgt.aimAt = -1;
          }
        }
      }
    }
  } else if (ball.state === "falling") {
    ball.y += H * 0.6 * dt;
    const col = Math.max(0, Math.min(W - 1, ball.x | 0));
    if (ball.y >= H - drifts[col] - kidU() * 0.3) {
      ball.y = H - drifts[col] - kidU() * 0.3;
      ball.state = "landed";
      impactPuff(ball.x, ball.y, 4);
      clearPulse(ball.x);
    }
  }

  if (ball.state === "landed") {
    // the designated thrower-back fetches it first
    let fetcher = -1;
    cast.forEach((ch, i) => {
      if (ch.aimAt < 0) return;
      if (ch.state === "collect" || ch.state === "sit" || ch.state === "shovel" ||
          ch.state === "addPatch" || ch.state === "carry" || ch.state === "admire") return;
      fetcher = i;
    });
    if (fetcher >= 0) {
      cast[fetcher].state = "chase";
      return;
    }
    // otherwise nearest free character fetches it; Antonius is eager
    let chaser = -1, bd = Infinity;
    cast.forEach((ch, i) => {
      if (ch.state === "collect" || ch.state === "sit" || ch.state === "shovel" ||
          ch.state === "addPatch" || ch.state === "carry" || ch.state === "admire") return;
      let d = Math.abs(ch.x - ball.x);
      if (ch.role === "boy") d *= 0.7;
      if (d < bd) { bd = d; chaser = i; }
    });
    if (chaser >= 0) cast[chaser].state = "chase";
  }
}

function startBreak() {
  build.breakActive = true;
  build.breakDur = rand(7, 13);
  ball.state = "held";
  ball.owner = 2;
  ball.aimAt = -1;
  ball.volleys = 0;
  cast.forEach((ch, i) => {
    if (ch.role === "adult") return;
    if (ch.state === "slide") sledge.f = ch.x / W;
    ch.state = "wander";
    ch.timer = rand(0.5, 1.5);
    ch.goalX = ch.x;
    ch.carrying = false;
    ch.throwIn = i === 2 ? 0.3 : rand(0.8, 2);
  });
}

function endBreak() {
  build.breakActive = false;
  build.breakT = rand(16, 30);
  ball.state = "held";
  ball.owner = 2;
  cast.forEach((ch) => {
    if (ch.role === "adult") return;
    ch.state = "toPile";
    ch.goalX = pickPileSpot(ch.x);
    ch.carrying = false;
  });
}

function drawFinishedSnowmen(c) {
  finishedSnowmen.forEach((s) => {
    if (s.state === "gone") return;
    const R = H * 0.038 * (s.s || 1);
    const x = s.f * W;
    const baseY = H - R * 0.1; // fixed — the pile surrounds the snowman, it doesn't lift it
    c.save();
    c.translate(x, baseY);
    if (s.state === "topple") c.rotate(s.tilt * s.dir);
    else if (s.wob > 0) c.rotate(Math.sin(s.wob * 16) * 0.07 * s.wob);
    drawSnowFigure(c, 0, 0, R, true, undefined, undefined, undefined, s.dec);
    c.restore();
    drawSnowBank(c, x, baseY, R);
  });
}

function updateSnowmen(dt) {
  finishedSnowmen.forEach((s) => {
    if (s.state === "gone") return;
    const R = H * 0.038 * (s.s || 1);
    if (s.state === "topple") {
      s.tilt += dt * 2.4;
      if (s.tilt >= 1.5) {
        s.state = "gone";
        const col = Math.max(0, Math.min(W - 1, (s.f * W) | 0));
        stamp(s.f * W, H - drifts[col] - R * 0.4, rand(3, 5)); // melted into the pile
        impactPuff(s.f * W, H - drifts[col], 5);
      }
      return;
    }
    if (s.wob > 0) s.wob -= dt * 1.4;
    if (s.grace > 0) { s.grace -= dt; return; } // freshly built: let it settle

    const x = s.f * W;
    const col = Math.max(0, Math.min(W - 1, x | 0));
    const own = drifts[col];
    const left = drifts[Math.max(0, (x - R * 1.6) | 0)];
    const right = drifts[Math.min(W - 1, (x + R * 1.6) | 0)];

    const diff = Math.abs(left - right);
    const heavy = Math.max(left, right);

    // big imbalance: the heavy side pushes it over
    if (heavy > H * 0.035 && diff > H * 0.07) {
      s.state = "topple";
      s.dir = left > right ? 1 : -1;
      return;
    }
    // moderate imbalance: wobble but stay up
    if (heavy > H * 0.02 && diff > H * 0.03) {
      s.wob = Math.max(s.wob, Math.min(1, diff / (H * 0.07)));
    }
    // a sudden collapse nearby dumps snow onto the snowman
    if (s.prevL >= 0) {
      const dropL = s.prevL - left, dropR = s.prevR - right;
      if (dropL > H * 0.04 || dropR > H * 0.04) {
        s.state = "topple";
        s.dir = dropL > dropR ? 1 : -1;
        s.prevL = left;
        s.prevR = right;
        return;
      }
      if (dropL > H * 0.012 || dropR > H * 0.012) s.wob = Math.max(s.wob, 0.6);
    }
    s.prevL = left;
    s.prevR = right;

    // sunken in a cleared hole: wobbly, a footfall right next to it tips it
    if (own < left - H * 0.02 || own < right - H * 0.02) {
      s.wob = Math.max(s.wob, 0.5);
      for (const ch of cast) {
        if (ch.moving && Math.abs(ch.x - x) < R * 0.9) {
          s.state = "topple";
          s.dir = ch.x >= x ? -1 : 1;
          break;
        }
      }
      if (s.state === "topple") return;
    }
    // a dashing kid knocks it over; a stroller just shudders it
    for (const ch of cast) {
      if (!ch.moving) continue;
      const d = Math.abs(ch.x - x);
      if (ch.state === "chase" && d < R * 0.55) {
        s.state = "topple";
        s.dir = ch.x >= x ? -1 : 1;
        break;
      }
      if ((ch.state === "wander" || ch.state === "chase") && d < R * 0.7) {
        s.wob = Math.max(s.wob, 0.5);
      }
    }
  });
  for (let i = finishedSnowmen.length - 1; i >= 0; i--) {
    if (finishedSnowmen[i].state === "gone") finishedSnowmen.splice(i, 1);
  }
}

function drawBall(c) {
  if (!isFight()) return;
  const u = kidU();
  let bx, by;
  if (ball.state === "held") {
    const ch = cast[ball.owner];
    const hp = ch.state === "windup"
      ? handPos(ch, "throw")
      : { x: ch.x - ch.dir * 1.0 * u * ch.scale, y: baseYOf(ch) - 3.4 * u * ch.scale };
    bx = hp.x; by = hp.y;
  } else if (ball.state === "flying") {
    bx = ball.from.x + (ball.to.x - ball.from.x) * ball.t;
    by = ball.from.y + (ball.to.y - ball.from.y) * ball.t - Math.sin(Math.PI * ball.t) * H * ball.arc;
  } else {
    bx = ball.x; by = ball.y;
  }
  c.fillStyle = "#ffffff";
  c.beginPath(); c.arc(bx, by, u * ball.r, 0, Math.PI * 2); c.fill();
  c.fillStyle = "rgba(200,215,235,0.6)";
  c.beginPath(); c.arc(bx + u * 0.12, by + u * 0.12, u * ball.r * 0.6, 0, Math.PI * 2); c.fill();
}

function drawGroundPresents(c) {
  groundPresents.forEach((p) => {
    const x = p.f * W;
    const col = Math.max(0, Math.min(W - 1, x | 0));
    const baseY = H - drifts[col];
    const w = p.w, h = p.h;
    c.fillStyle = p.box;
    c.fillRect(x - w / 2, baseY - h, w, h);
    c.fillRect(x - w / 2 - 1.5, baseY - h, w + 3, h * 0.24); // lid
    c.fillStyle = p.ribbon;
    c.fillRect(x - w * 0.09, baseY - h, w * 0.18, h); // vertical ribbon
    c.fillRect(x - w / 2 - 1.5, baseY - h * 0.72, w + 3, h * 0.12); // horizontal ribbon
    c.beginPath(); // bow
    c.ellipse(x - w * 0.16, baseY - h - 2.5, w * 0.15, 3.5, -0.4, 0, Math.PI * 2);
    c.ellipse(x + w * 0.16, baseY - h - 2.5, w * 0.15, 3.5, 0.4, 0, Math.PI * 2);
    c.fill();
  });
}

function throwBackBall(x, y) {
  // flies back out toward the center of the screen — grows the whole way, then splats
  const tx = W / 2, ty = H * 0.5;
  const T = rand(0.5, 0.75);
  userBalls.push({
    x, y,
    vx: (tx - x) / T,
    vy: (ty - y) / T,
    r0: Math.max(3, kidU() * 0.5),
    r: Math.max(3, kidU() * 0.5),
    grow: H * 0.06,
    throwBack: true,
    age: 0,
    T,
  });
}

function drawFight(c, t, dt) {
  updateFight(dt);
  updateSnowmen(dt);
  drawFinishedSnowmen(c);
  drawBuildSnowman(c, dt);
  drawGroundPresents(c);

  // parked sledge (when nobody has hooked up to it or is riding it)
  const sledgeAttached = ["toBarrowSpot", "loadBarrow", "pushBarrow", "dumpBarrow"].includes(cast[0].state);
  if (!sledgeAttached && !cast.some((ch) => ch.state === "toSledge" || ch.state === "toPeak" || ch.state === "slide")) {
    const sx = sledge.f * W;
    const col = Math.max(0, Math.min(W - 1, sx | 0));
    drawSledge(c, sx, H - drifts[col], 1, kidU() * 1.5, 0);
  }

  cast.forEach((ch) => {
    let pose = "walk";
    if (ch.state === "windup") pose = "throw";
    else if (ch.state === "collect" || ch.state === "carry" || ch.state === "addPatch") pose = "catch";
    else if (ch.state === "shovel") pose = "shovel";
    else if (ch.state === "toBarrowSpot" || ch.state === "loadBarrow" || ch.state === "pushBarrow" || ch.state === "dumpBarrow") pose = "barrow";
    else if (ch.state === "slide") {
      drawSledge(c, ch.x, ch.baseYS, ch.slideDir || 1, kidU() * ch.scale * 1.3, 0);
      pose = "sit";
    }
    else if (ch.state === "sit") pose = "sit";
    drawChar(c, ch, pose);
    if (ch.state === "toSledge" || ch.state === "toPeak") {
      // dragging the sledge along behind
      drawSledge(c, ch.x - ch.dir * 1.7 * kidU() * ch.scale, ch.baseYS, ch.dir, kidU() * ch.scale, 0);
    }
    if (ch.carrying) {
      const u = kidU() * ch.scale;
      const hp = handPos(ch, "catch");
      c.fillStyle = "#ffffff";
      c.beginPath();
      c.arc(hp.x + ch.dir * u * 0.3, hp.y, u * 0.4, 0, Math.PI * 2);
      c.fill();
    }
  });
  drawBall(c);

  // dad's playful snowballs
  for (let i = playBalls.length - 1; i >= 0; i--) {
    const b = playBalls[i];
    b.vy += 320 * dt;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    if (b.x < -30 || b.x > W + 30) { playBalls.splice(i, 1); continue; }
    const col = Math.max(0, Math.min(W - 1, b.x | 0));
    if (b.y >= H - drifts[col] - b.r * 0.5) {
      stamp(b.x, H - drifts[col] - b.r, rand(1.5, 2.5));
      impactPuff(b.x, H - drifts[col], 3);
      playBalls.splice(i, 1);
    } else {
      c.fillStyle = "#ffffff";
      c.beginPath();
      c.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      c.fill();
    }
  }

  // viewer's snowballs
  for (let i = userBalls.length - 1; i >= 0; i--) {
    const b = userBalls[i];
    b.age = (b.age || 0) + dt;
    if (b.throwBack) {
      // flying back out toward the screen — grows the whole way, then splats
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.r = b.r0 + b.grow * b.age;
      if (b.age >= b.T) {
        splats.push({
          x: b.x, y: b.y, r: b.r, life: 1,
          pts: Array.from({ length: 9 }, () => 0.62 + Math.random() * 0.75),
          drops: Array.from({ length: 5 }, () => ({
            a: rand(0, Math.PI * 2),
            d: 1.15 + Math.random() * 0.95,
            s: 0.16 + Math.random() * 0.24,
          })),
        });
        userBalls.splice(i, 1);
      } else {
        c.fillStyle = "#ffffff";
        c.beginPath(); c.arc(b.x, b.y, b.r, 0, Math.PI * 2); c.fill();
      }
      continue;
    }
    b.vy += 430 * dt;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    if (b.x < -40 || b.x > W + 40) { userBalls.splice(i, 1); continue; }
    if (b.age > 0.12) {
      // hit a person → they may throw it back once their task is done
      let hit = false;
      for (const ch of cast) {
        const u = kidU() * ch.scale;
        if (Math.abs(b.x - ch.x) < u * 1.3 && b.y > ch.baseYS - 5.5 * u && b.y < ch.baseYS + u * 1.5) {
          if (Math.random() < 0.7) {
            const working = ch.state === "fetchSledge" || ch.state === "toBarrowSpot" || ch.state === "loadBarrow" ||
              ch.state === "pushBarrow" || ch.state === "dumpBarrow" || ch.state === "toPile" ||
              ch.state === "carry" || ch.state === "addPatch" || ch.state === "toShovel" || ch.state === "shovel";
            if (working) {
              ch.pendingThrowBack = true; // finish the haul first, then throw back
            } else {
              const hp = handPos(ch, "throw");
              throwBackBall(hp.x, hp.y);
              ch.jumpT = 0.5;
            }
          }
          impactPuff(b.x, b.y, 3);
          hit = true;
          break;
        }
      }
      if (hit) { userBalls.splice(i, 1); continue; }
      // hit santa → he tosses it back too
      if (Math.abs(b.x - santa.x) < 44 && Math.abs(b.y - santa.y) < 32) {
        if (Math.random() < 0.7) throwBackBall(santa.x, santa.y + 8);
        impactPuff(b.x, b.y, 3);
        userBalls.splice(i, 1);
        continue;
      }
    }
    const col = Math.max(0, Math.min(W - 1, b.x | 0));
    if (b.vy > 0 && b.y >= H - drifts[col] - b.r * 0.5) {
      stamp(b.x, H - drifts[col] - b.r, rand(1.5, 2.5));
      impactPuff(b.x, H - drifts[col], 3);
      userBalls.splice(i, 1);
    } else if (b.y > H + 50) {
      userBalls.splice(i, 1);
    } else {
      c.fillStyle = "#ffffff";
      c.beginPath();
      c.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      c.fill();
    }
  }

  // snow splats on the screen — irregular splash, not a plain circle
  for (let i = splats.length - 1; i >= 0; i--) {
    const s = splats[i];
    s.life -= dt * 2.4;
    s.r += dt * 26;
    if (s.life <= 0) { splats.splice(i, 1); continue; }
    c.globalAlpha = Math.max(0, s.life) * 0.9;
    c.fillStyle = "#ffffff";
    // jagged snow-splat blob
    c.beginPath();
    const n = s.pts.length;
    for (let k = 0; k <= n; k++) {
      const ang = (k / n) * Math.PI * 2;
      const rad = s.r * s.pts[k % n];
      const px = s.x + Math.cos(ang) * rad;
      const py = s.y + Math.sin(ang) * rad;
      if (k === 0) c.moveTo(px, py); else c.lineTo(px, py);
    }
    c.closePath();
    c.fill();
    // droplets flung outward
    s.drops.forEach((d) => {
      c.beginPath();
      c.arc(s.x + Math.cos(d.a) * s.r * d.d, s.y + Math.sin(d.a) * s.r * d.d, s.r * d.s, 0, Math.PI * 2);
      c.fill();
    });
    c.globalAlpha = 1;
  }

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
const santa = { x: -130, dir: 1, yBase: 0, y: 0, distractT: 0, speed: 80, phase: 0, trail: [], lastTrail: 0 };
const santaDrops = []; // presents tumbling out of the net
const groundPresents = []; // dropped presents that stay put, like the tree ones

function resetSanta() {
  santaDrops.length = 0;
  santa.dir = Math.random() < 0.5 ? 1 : -1;
  santa.x = santa.dir > 0 ? -130 : W + 130;
  // normally avoid the message text: fly above it or well below it
  const above = rand(H * 0.03, Math.max(H * 0.06, textBounds.y0 - H * 0.1));
  const below = rand(Math.min(textBounds.y1 + H * 0.1, H * 0.6), H * 0.68);
  santa.yBase = Math.random() < 0.5 ? above : below;
  santa.y = santa.yBase;
  santa.distractT = 0;
  santa.speed = 60 + Math.random() * 70;
  santa.phase = rand(0, Math.PI * 2);
  santa.trail = [];
}

function updateSanta(t, dt) {
  santa.x += santa.dir * santa.speed * dt;
  if ((santa.dir > 0 && santa.x > W + 150) || (santa.dir < 0 && santa.x < -150)) resetSanta();

  // a snowball hit makes santa distracted: he dips down toward the text
  if (santa.distractT > 0) santa.distractT -= dt;
  const bob = Math.sin(t * 0.0011 + santa.phase) * 30;
  let targetY = santa.yBase + bob;
  if (santa.distractT > 0) {
    targetY = (textBounds.y0 + textBounds.y1) / 2 + bob * 0.4;
    const surf = textSurfaceAt(santa.x);
    if (surf < H && santa.y >= surf - 6) {
      clearTextSnow();
      impactPuff(santa.x, surf, 10);
      santa.distractT = 0; // bumped the word: snow cleared, back up he goes
    }
  }
  santa.y += (targetY - santa.y) * Math.min(1, dt * 2.5);

  if (t - santa.lastTrail > 90) {
    santa.trail.push({ x: santa.x - santa.dir * 34, y: santa.y + 6, life: 1 });
    santa.lastTrail = t;
    if (santa.trail.length > 16) santa.trail.shift();
  }
  for (const p of santa.trail) p.life -= dt * 0.55;
  santa.trail = santa.trail.filter((p) => p.life > 0);

  // presents falling out of the net
  for (let i = santaDrops.length - 1; i >= 0; i--) {
    const p = santaDrops[i];
    p.vy += 230 * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    const col = Math.max(0, Math.min(W - 1, p.x | 0));
    if (p.y >= H - drifts[col] - p.size * 0.5) {
      // permanent present, just like the ones under the tree
      stamp(p.x, H - drifts[col] - p.size, rand(1.5, 2.5));
      impactPuff(p.x, H - drifts[col], 3);
      groundPresents.push({
        f: p.x / W,
        w: p.size * 1.7,
        h: p.size * 1.35,
        box: p.col,
        ribbon: ["#fbbf24", "#f4f7fc", "#ef4444", "#22c55e"][randInt(4)],
      });
      if (groundPresents.length > 14) groundPresents.shift();
      santaDrops.splice(i, 1);
    } else if (p.y > H + 30) {
      santaDrops.splice(i, 1);
    }
  }
}

// top of the snow piled on the text at x; H when the text carries no snow
function textSurfaceAt(x) {
  let surf = H;
  for (let i = Math.max(0, (x - 15) | 0); i <= Math.min(W - 1, (x + 15) | 0); i++) {
    if (textTop[i] < surf) surf = textTop[i];
  }
  return surf;
}

function clearTextSnow() {
  const pad = 12;
  pileCtx.clearRect(textBounds.x0 - pad, textBounds.y0 - pad - 6,
    textBounds.x1 - textBounds.x0 + pad * 2, textBounds.y1 - textBounds.y0 + pad * 2 + 10);
  for (let x = 0; x < W; x++) textTop[x] = H;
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

  // presents tumbling out of the net
  for (const p of santaDrops) {
    ctx.fillStyle = p.col;
    ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    ctx.strokeStyle = "rgba(255,255,255,0.8)";
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - p.size / 2);
    ctx.lineTo(p.x, p.y + p.size / 2);
    ctx.stroke();
  }

  const y = santa.y;
  const s = Math.max(0.8, Math.min(1.4, H / 700));

  c.save();
  c.translate(santa.x, y);
  c.scale(santa.dir * s, s); // mirror to face the direction of travel
  c.rotate(Math.sin(t * 0.0011 + santa.phase) * 0.05); // gentle rocking

  // reins: sleigh to each pair of the V formation
  c.strokeStyle = "rgba(120,85,55,0.9)";
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(-6, 2); c.lineTo(40, -4);
  c.moveTo(-6, 4); c.lineTo(40, 8);
  c.moveTo(40, -4); c.lineTo(56, -10);
  c.moveTo(40, 8); c.lineTo(56, 4);
  c.moveTo(56, -10); c.lineTo(72, -16);
  c.moveTo(56, 4); c.lineTo(72, -2);
  c.stroke();

  drawReindeer(c, 40, -4, t, false);
  drawReindeer(c, 40, 8, t + 300, false);
  drawReindeer(c, 56, -10, t + 600, false);
  drawReindeer(c, 56, 4, t + 900, false);
  drawReindeer(c, 72, -16, t + 1200, false);
  drawReindeer(c, 72, -2, t + 1500, true); // Rudolph leads the team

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

  // garland with lights along the side
  c.strokeStyle = "#166534";
  c.lineWidth = 1.6;
  c.beginPath();
  c.moveTo(-24, 5);
  c.quadraticCurveTo(-9, 9, 6, 5);
  c.stroke();
  const bulbs = ["#fbbf24", "#ef4444", "#4ade80", "#60a5fa", "#f472b6", "#fbbf24"];
  for (let i = 0; i < bulbs.length; i++) {
    const bx = -22 + i * 5.4;
    const by = 6.4 + Math.sin(i * 1.9) * 1.1;
    c.fillStyle = bulbs[i];
    c.beginPath(); c.arc(bx, by, 1.1, 0, Math.PI * 2); c.fill();
  }
  // gold star on the side panel
  c.fillStyle = "#fbbf24";
  drawStar(c, -9, 8.5, 5, 2.6, 1.1);

  // net bag of presents trailing behind the sleigh
  const bagItems = [
    { x: -29, y: 1, c: "#ef4444" }, { x: -37, y: 4, c: "#4ade80" },
    { x: -45, y: 0, c: "#60a5fa" }, { x: -53, y: 3, c: "#fbbf24" },
    { x: -33, y: 7, c: "#a78bfa" }, { x: -49, y: 7, c: "#f472b6" },
  ];
  bagItems.forEach((p) => {
    c.fillStyle = p.c;
    c.fillRect(p.x - 2.6, p.y - 2.6, 5.2, 5.2);
    c.strokeStyle = "rgba(255,255,255,0.75)";
    c.lineWidth = 0.7;
    c.beginPath();
    c.moveTo(p.x, p.y - 2.6); c.lineTo(p.x, p.y + 2.6);
    c.stroke();
  });
  // net mesh
  c.strokeStyle = "rgba(222,205,170,0.75)";
  c.lineWidth = 0.7;
  c.beginPath();
  for (let gx = -60; gx <= -26; gx += 5) {
    c.moveTo(gx, -7); c.lineTo(gx + 5, 11);
    c.moveTo(gx + 5, -7); c.lineTo(gx, 11);
  }
  c.stroke();
  // bag outline
  c.strokeStyle = "rgba(222,205,170,0.9)";
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(-22, 0);
  c.quadraticCurveTo(-30, -8, -40, -5);
  c.quadraticCurveTo(-50, -9, -58, -3);
  c.quadraticCurveTo(-65, 3, -57, 8);
  c.quadraticCurveTo(-46, 12, -36, 9);
  c.quadraticCurveTo(-27, 9, -22, 6);
  c.closePath();
  c.stroke();
  // rope tie at the sleigh
  c.strokeStyle = "#8b5a2b";
  c.lineWidth = 1.4;
  c.beginPath(); c.moveTo(-23, -1); c.lineTo(-21, 7); c.stroke();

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

  // per-column text top (so oversized piles can slump) + glyph segments per column
  letterTop = new Float32Array(W);
  letterTop.fill(H);
  letterSegs = new Array(W);
  textSig = NaN;
  textBounds = { x0: W, y0: H, x1: 0, y1: 0 };
  for (let x = 0; x < W; x++) {
    const segs = [];
    let start = -1, last = -1;
    for (let y = 0; y < H; y++) {
      const on = maskData[(y * W + x) * 4 + 3] > 40;
      if (on) {
        if (start < 0) start = y;
        last = y;
      } else if (start >= 0) {
        segs.push([start, y - 1]);
        start = -1;
      }
    }
    if (start >= 0) segs.push([start, H - 1]);
    letterSegs[x] = segs;
    if (segs.length) {
      letterTop[x] = segs[0][0];
      if (x < textBounds.x0) textBounds.x0 = x;
      if (x > textBounds.x1) textBounds.x1 = x;
      if (segs[0][0] < textBounds.y0) textBounds.y0 = segs[0][0];
      if (last > textBounds.y1) textBounds.y1 = last;
    }
  }

  pile = document.createElement("canvas");
  pile.width = W; pile.height = H;
  pileCtx = pile.getContext("2d");

  buildTreeCanvas();
  resetSanta();
  resetFight();

  drifts = new Float32Array(W);
  packed = new Float32Array(W);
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

// solid snow base so no dark void shows under the piles
function baseBand(col) {
  const d = drifts[col];
  if (d > 3.5) {
    // solid packed body; the top 3px is left to the soft blob texture
    pileCtx.fillStyle = "rgba(240,246,255,0.95)";
    pileCtx.fillRect(col, H - d + 3, 1, d - 3);
  } else if (d > 0.5) {
    pileCtx.fillStyle = "rgba(240,246,255,0.92)";
    pileCtx.fillRect(col, H - d, 1, d);
  }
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
      const d = drifts[x] + (avg - drifts[x]) * 0.12;
      stamp(x, H - d - 1, rand(1, 2.2));
      drifts[x] = d;
      baseBand(x);
    }
  }
}

// exposed (unpacked) snow slowly sublimates; the packed core never decays
function decaySnow(dt) {
  const rate = 0.3; // px/s — gentle, just keeps the drifts from ballooning
  for (let i = 1; i < W - 1; i++) {
    if (drifts[i] <= packed[i] + 0.03) continue;
    const oldD = drifts[i];
    const newD = Math.max(packed[i], oldD - rate * dt);
    if (newD < oldD) {
      pileCtx.clearRect(i - 2, H - oldD - 1, 4, oldD - newD + 2);
      drifts[i] = newD;
      stamp(i, H - newD - 1, 1.5 + (i % 3) * 0.3); // keep the lowered surface textured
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

  drawTextSnow();
  ctx.drawImage(pile, 0, 0);
  ctx.drawImage(treeCanvas, 0, 0);
  drawTreeLights(ctx, t);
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
          const grow = f.size * FLAKE_SCALE * 0.6;
          drifts[col] += grow;
          baseBand(col);
          if (col > 0) { drifts[col - 1] += grow * 0.5; baseBand(col - 1); }
          if (col < W - 1) { drifts[col + 1] += grow * 0.5; baseBand(col + 1); }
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
  decaySnow(dt);
  settleTextTops();
  collapseText();
  smoothTextSnow();
  requestAnimationFrame(loop);
}

window.addEventListener("resize", rebuildScene);
canvas.addEventListener("mousemove", (e) => { mouse.x = e.clientX; mouse.y = e.clientY; });
canvas.addEventListener("mouseleave", () => { mouse.x = -9999; mouse.y = -9999; });

// drag & drop the family (mouse or touch)
const drag = { ch: null, id: -1 };
canvas.addEventListener("pointerdown", (e) => {
  if (drag.ch) return;
  const r = canvas.getBoundingClientRect();
  const mx = e.clientX - r.left, my = e.clientY - r.top;
  let best = null, bd = Infinity;
  cast.forEach((ch) => {
    const u = kidU() * ch.scale;
    const d = Math.hypot(mx - ch.x, my - (ch.baseYS - 3 * u));
    if (d < Math.max(34, 2.6 * u) && d < bd) { bd = d; best = ch; }
  });
  if (best) {
    drag.ch = best;
    drag.id = e.pointerId;
    best.state = "drag";
    best.moving = false;
    best.carrying = false;
    best.aimAt = -1;
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  } else {
    // viewer hurls a snowball from the bottom of the screen toward the tap
    const x0 = W / 2, y0 = H + 6;
    const dist = Math.hypot(mx - x0, my - y0);
    const T = Math.max(0.45, Math.min(0.95, dist / 650));
    userBalls.push({
      x: x0, y: y0,
      vx: (mx - x0) / T,
      vy: (my - y0 - 0.5 * 430 * T * T) / T,
      r: Math.max(4, kidU() * 0.7),
      throwBack: false,
      fromX: x0,
    });
    e.preventDefault();
  }
});
canvas.addEventListener("pointermove", (e) => {
  if (!drag.ch || e.pointerId !== drag.id) return;
  const r = canvas.getBoundingClientRect();
  const nx = Math.max(H * 0.05, Math.min(W - H * 0.05, e.clientX - r.left));
  const ny = e.clientY - r.top;
  if (Math.abs(nx - drag.ch.x) > 1) drag.ch.dir = nx > drag.ch.x ? 1 : -1;
  drag.ch.x = nx;
  drag.ch.baseYS = ny;
  e.preventDefault();
});
function endDrag(e) {
  if (!drag.ch || (e && e.pointerId !== drag.id)) return;
  const ch = drag.ch;
  drag.ch = null;
  drag.id = -1;
  if (build.mode === "build" && !build.breakActive && ch.role !== "adult") {
    ch.state = "toPile";
    ch.goalX = pickPileSpot(ch.x);
  } else if (isFight() && ball.state === "held" && ball.owner === cast.indexOf(ch)) {
    ch.state = "windup"; // still holding the ball — throw it right away
    ch.timer = 0.25;
  } else {
    ch.state = "wander";
    ch.timer = rand(0.5, 1.5);
    ch.goalX = ch.x;
  }
  impactPuff(ch.x, ch.baseYS, 4); // landing poof
}
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);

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