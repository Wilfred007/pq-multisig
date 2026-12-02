// Dotted, slowly-breathing particle orbs in the Gildado Labs style (cyan -> violet).
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function orb(canvas, { seed = 0, rings = 46, perRing = 90, speed = 1 } = {}) {
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const size = () => {
    const r = canvas.getBoundingClientRect();
    canvas.width = r.width * dpr;
    canvas.height = r.height * dpr;
  };
  size();
  window.addEventListener('resize', size);

  const pts = [];
  for (let i = 0; i < rings; i++) {
    const phi = (Math.PI * (i + 0.5)) / rings;
    const n = Math.max(6, Math.round(perRing * Math.sin(phi)));
    for (let j = 0; j < n; j++) pts.push([phi, (2 * Math.PI * j) / n]);
  }

  const draw = (t) => {
    const w = canvas.width, h = canvas.height, R = Math.min(w, h) * 0.42;
    ctx.clearRect(0, 0, w, h);
    const time = (t / 1000) * speed + seed;
    const rotY = time * 0.12, rotX = 0.5 + Math.sin(time * 0.2) * 0.15;
    const cy = Math.cos(rotY), sy = Math.sin(rotY), cx = Math.cos(rotX), sx = Math.sin(rotX);
    for (const [phi, th] of pts) {
      const wave = 1 + 0.16 * Math.sin(phi * 5 + time * 1.3) * Math.cos(th * 3 - time * 0.7);
      let x = Math.sin(phi) * Math.cos(th) * wave;
      let y = Math.cos(phi) * wave;
      let z = Math.sin(phi) * Math.sin(th) * wave;
      [x, z] = [x * cy + z * sy, -x * sy + z * cy];
      [y, z] = [y * cx - z * sx, y * sx + z * cx];
      if (z < -0.15) continue;
      const depth = (z + 1) / 2;
      const hue = 195 + (1 - (y + 1) / 2) * 75; // cyan (top) -> violet (bottom)
      ctx.fillStyle = `hsla(${hue}, 95%, ${55 + depth * 18}%, ${0.15 + depth * 0.85})`;
      const r = (0.6 + depth * 1.6) * dpr;
      ctx.beginPath();
      ctx.arc(w / 2 + x * R, h / 2 + y * R, r, 0, Math.PI * 2);
      ctx.fill();
    }
    if (!reduce) requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}

orb(document.getElementById('orb-a'), { seed: 0 });
orb(document.getElementById('orb-b'), { seed: 7, speed: 0.7, rings: 40 });
