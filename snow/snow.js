"use strict";
/*
Snow simulation — night-sky edition
by Eugene

Layers: far/mid/near flakes with depth-based size, speed and opacity.
Features: twinkling stars, moon glow, wind gusts, mouse repulsion,
snow piling on the message text and on the ground (heightfield drifts).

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
let drifts;         // ground snow heightfield, drifts[x] = px from bottom
let stars = [];
let flakes = [];
const mouse = { x: -9999, y: -9999 };

const rand = (a, b) => a + Math.random() * (b - a);

// --- soft radial flake sprite (pre-rendered for fast drawImage) ---
function makeSprite(mid) {
  const s = document.createElement("canvas");
  s.width = s.height = 64;
  const c = s.getContext("2d");
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.22, mid);
  g.addColorStop(1, "rgba(255,255,255,0)");
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 64);
  return s;
}
const spriteWhite = makeSprite("rgba(238,244,255,0.95)");
const spriteBlue = makeSprite("rgba(198,218,255,0.95)");

// depth layers: [count, size range, fall speed px/s, base alpha]
const LAYERS = [
  { count: 260, size: [0.8, 1.8], speed: [18, 32], alpha: 0.35 },
  { count: 200, size: [2.0, 3.5], speed: [38, 62], alpha: 0.6 },
  { count: 110, size: [3.5, 6.5], speed: [72, 115], alpha: 0.9 },
];

function makeFlake(layer, y) {
  const L = LAYERS[layer];
  return {
    layer,
    size: rand(L.size[0], L.size[1]),
    speed: rand(L.speed[0], L.speed[1]),
    alpha: L.alpha * rand(0.8, 1),
    phase: rand(0, Math.PI * 2),
    sway: rand(0.3, 0.9) * (0.5 + layer * 0.4),
    sprite: layer === 2 && Math.random() < 0.25 ? spriteBlue : spriteWhite,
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
}

function getFont() {
  const ratio = 70 / 1000;
  const size = (0.5 * canvas.height + 0.5 * canvas.width) * ratio;
  return (size | 0) + "px Papyrus, 'Brush Script MT', 'Courier New'";
}

function getLineHeight() {
  const ratio = 100 / 800;
  return (0.5 * canvas.height + 0.5 * canvas.width) * ratio;
}

function drawMessage(c) {
  const message = getURLParameter("message") || "Looking for the meaning of Life under the snow?";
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

  // signature
  const from = getURLParameter("from") || "Eugene";
  c.font = "16px 'Courier New', monospace";
  c.fillStyle = "rgba(255,182,193,0.55)";
  c.textAlign = "right";
  c.fillText("~ " + from, W - 24, H - 20);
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
  fillTextMultiLine(maskCtx, getURLParameter("message") || "Looking for the meaning of Life under the snow?",
    W * 0.2, H * 0.2, W * 0.6, lineHeight);
  maskData = maskCtx.getImageData(0, 0, W, H).data;

  pile = document.createElement("canvas");
  pile.width = W; pile.height = H;
  pileCtx = pile.getContext("2d");

  drifts = new Float32Array(W);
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
  const s = size * 4;
  pileCtx.globalAlpha = 0.85;
  pileCtx.drawImage(spriteWhite, x - s / 2, y - s / 2, s, s);
  pileCtx.globalAlpha = 1;
}

function landOnGround(f) {
  const col = f.x | 0;
  if (col < 0 || col >= W) return;
  stamp(f.x, H - drifts[col] - f.size, f.size);
  const grow = f.size * 1.4;
  drifts[col] = Math.min(drifts[col] + grow, H * 0.16);
  if (col > 0) drifts[col - 1] = Math.min(drifts[col - 1] + grow * 0.5, H * 0.16);
  if (col < W - 1) drifts[col + 1] = Math.min(drifts[col + 1] + grow * 0.5, H * 0.16);
}

// gentle relaxation keeps drift slopes natural
function settleDrifts() {
  for (let i = 0; i < 40; i++) {
    const x = 1 + randInt(W - 2);
    const avg = (drifts[x - 1] + drifts[x + 1]) / 2;
    drifts[x] += (avg - drifts[x]) * 0.08;
  }
}
function randInt(n) { return Math.floor(Math.random() * n); }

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
      const leftFree = !maskHit(f.x - 1, f.y + f.size);
      const rightFree = !maskHit(f.x + 1, f.y + f.size);
      if (f.slideDir === 0) {
        // pick a slide side once per contact, preferring the wind direction
        f.slideDir = rightFree ? (wind >= 0 ? 1 : (leftFree ? -1 : 0))
                     : leftFree ? -1 : 0;
      }
      const dir = f.slideDir;
      if (dir !== 0 && !maskHit(f.x + dir, f.y + f.size)) {
        f.x += dir; // slide down along the side of the letter
      } else if (dir !== 0 && !maskHit(f.x - dir, f.y + f.size)) {
        f.x -= dir;
        f.slideDir = -dir;
      } else {
        // resting on top of a letter → accumulate
        stamp(f.x, f.y, f.size);
        flakes[i] = makeFlake(f.layer, -rand(5, 60));
        continue;
      }
    }
    const col = f.x | 0;
    if (col >= 0 && col < W && f.y >= H - drifts[col] - f.size) {
      landOnGround(f);
      flakes[i] = makeFlake(f.layer, -rand(5, 60));
      continue;
    }

    const twinkle = 0.75 + 0.25 * Math.sin(t * 0.003 + f.phase * 7);
    ctx.globalAlpha = f.alpha * twinkle;
    const s = f.size * 4;
    ctx.drawImage(f.sprite, f.x - s / 2, f.y - s / 2, s, s);
  }
  ctx.globalAlpha = 1;

  ctx.drawImage(pile, 0, 0);

  settleDrifts();
  requestAnimationFrame(loop);
}

window.addEventListener("resize", rebuildScene);
canvas.addEventListener("mousemove", (e) => { mouse.x = e.clientX; mouse.y = e.clientY; });
canvas.addEventListener("mouseleave", () => { mouse.x = -9999; mouse.y = -9999; });

document.addEventListener("DOMContentLoaded", () => {
  rebuildScene();
  requestAnimationFrame(loop);
});