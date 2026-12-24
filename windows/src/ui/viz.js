'use strict';
// Draws the music. Colours come from the skin.
const VISUALIZATIONS = ['starburst', 'bars', 'scope', 'logo'];

class Visualizer {
  constructor(canvas, analyser) {
    Object.assign(this, { canvas, analyser, kind: 'starburst', active: false, logo: null, energy: 0, streaks: [], peaks: [], time: 0 });
    this.context = canvas.getContext('2d');
    this.spectrum = new Uint8Array(analyser.frequencyBinCount);
    this.wave = new Uint8Array(analyser.fftSize);
    this.calm = matchMedia('(prefers-reduced-motion: reduce)');
    for (let i = 0; i < 190; i++) this.streaks.push(this.#streak(Math.random()));
    const loop = (now) => { requestAnimationFrame(loop); this.#frame(now); };
    requestAnimationFrame(loop);
  }

  setColors(colors) { this.colors = colors; this.stale = true; }
  setKind(kind) { this.kind = kind; this.stale = true; }
  setActive(active) { this.active = active; this.stale = true; }
  setLogo(image) { this.logo = image; this.stale = true; }

  #streak(distance = 0) {
    return { angle: Math.random() * Math.PI * 2, distance, speed: 0.12 + Math.random() * 0.3, length: 0.05 + Math.random() * 0.16, tone: Math.random() };
  }

  #frame(now) {
    const { canvas } = this;
    if (!canvas.clientWidth || document.hidden) return;
    const scale = Math.min(devicePixelRatio, 1.5);
    const [w, h] = [Math.round(canvas.clientWidth * scale), Math.round(canvas.clientHeight * scale)];
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; this.stale = true; }
    const step = Math.min((now - (this.last ?? now)) / 1000, 0.1);
    this.last = now;
    // While stopped the picture stands still, so nothing is drawn again.
    if (!this.stale && (!this.active || this.calm.matches) && this.energy < 0.01) return;
    this.stale = false;
    if (this.active) { this.analyser.getByteFrequencyData(this.spectrum); this.analyser.getByteTimeDomainData(this.wave); } else { this.spectrum.fill(0); this.wave.fill(128); }
    let sum = 0;
    for (let i = 1; i < 60; i++) sum += this.spectrum[i];
    const level = this.calm.matches ? 0 : sum / 60 / 255;
    this.energy += (level - this.energy) * Math.min(1, step * 8);
    this.time += step * (0.4 + this.energy * 2);
    this[`draw_${this.kind}`](this.context, w, h, step);
  }

  #glow(c, w, h, x, y) {
    const [light, middle, dark] = this.colors;
    const gradient = c.createRadialGradient(x, y, 0, x, y, Math.hypot(w, h) * (0.5 + this.energy * 0.2));
    gradient.addColorStop(0, light);
    gradient.addColorStop(0.36, middle);
    gradient.addColorStop(1, dark);
    c.globalAlpha = 1;
    c.fillStyle = gradient;
    c.fillRect(0, 0, w, h);
  }

  draw_starburst(c, w, h, step) {
    const [x, y, reach] = [w * 0.46, h * 0.6, Math.hypot(w, h) * 0.62];
    this.#glow(c, w, h, x, y);
    c.lineCap = 'round';
    const moving = this.active && !this.calm.matches ? step * (0.25 + this.energy * 2.2) : 0;
    this.streaks.forEach((s, i) => {
      s.distance += s.speed * moving * (0.3 + s.distance);
      if (s.distance > 1) this.streaks[i] = s = this.#streak(0.08);
      const [near, far] = [0.1 + s.distance, 0.1 + s.distance + s.length * (0.2 + s.distance)];
      c.strokeStyle = s.tone > 0.75 ? this.colors[2] : s.tone > 0.4 ? '#fff' : this.colors[0];
      c.globalAlpha = Math.min(1, s.distance * 3) * (s.tone > 0.75 ? 0.28 : 0.38);
      c.lineWidth = (s.tone > 0.75 ? 4 : 2.4) * (w / 900);
      c.beginPath();
      c.moveTo(x + Math.cos(s.angle) * near * reach, y + Math.sin(s.angle) * near * reach * 0.8);
      c.lineTo(x + Math.cos(s.angle + 0.03) * far * reach, y + Math.sin(s.angle + 0.03) * far * reach * 0.8);
      c.stroke();
    });
    c.strokeStyle = '#fff';
    for (let line = 0; line < 5; line++) {
      c.globalAlpha = 0.85 - line * 0.15;
      c.lineWidth = (3 - line * 0.4) * (w / 700);
      c.beginPath();
      for (let i = 0; i <= 90; i++) {
        const px = (i / 90) * w;
        const swell = Math.exp(-(((px - x) / (w * 0.36)) ** 2));
        const sample = (this.wave[Math.floor((i / 90) * (this.wave.length - 1))] - 128) / 128;
        const py = y + Math.sin(px / (w * (0.075 + line * 0.014)) + line + this.time * 2) * h * (0.04 + line * 0.022) * swell * (0.7 + this.energy * 1.6) + sample * h * 0.22 * swell + (line - 2) * 4;
        if (i) c.lineTo(px, py); else c.moveTo(px, py);
      }
      c.stroke();
    }
    c.globalAlpha = 1;
  }

  draw_bars(c, w, h, step) {
    c.globalAlpha = 1;
    c.fillStyle = '#000';
    c.fillRect(0, 0, w, h);
    const count = 40;
    const width = w / count;
    const gradient = c.createLinearGradient(0, h, 0, 0);
    gradient.addColorStop(0, this.colors[2]);
    gradient.addColorStop(0.5, this.colors[1]);
    gradient.addColorStop(1, this.colors[0]);
    for (let i = 0; i < count; i++) {
      const [from, to] = [i, i + 1].map((n) => Math.floor(2 * (this.spectrum.length * 0.36) ** (n / count)));
      let top = 0;
      for (let b = from; b <= Math.max(from, to - 1); b++) top = Math.max(top, this.spectrum[b]);
      const height = Math.max(h * 0.008, (top / 255) ** 1.4 * h * 0.92);
      this.peaks[i] = Math.max(height, (this.peaks[i] ?? 0) - h * 0.45 * step);
      c.fillStyle = gradient;
      c.fillRect(i * width + 1.5, h - height, width - 3, height);
      c.fillStyle = this.colors[0];
      c.fillRect(i * width + 1.5, h - this.peaks[i] - h * 0.014, width - 3, h * 0.007);
    }
  }

  draw_scope(c, w, h) {
    c.globalAlpha = 1;
    c.fillStyle = '#000';
    c.fillRect(0, 0, w, h);
    c.strokeStyle = this.colors[2];
    c.lineWidth = 1;
    c.beginPath();
    for (let i = 1; i < 10; i++) { c.moveTo((i * w) / 10, 0); c.lineTo((i * w) / 10, h); }
    for (let i = 1; i < 6; i++) { c.moveTo(0, (i * h) / 6); c.lineTo(w, (i * h) / 6); }
    c.stroke();
    for (const [width, alpha] of [[9, 0.25], [2.5, 1]]) {
      c.strokeStyle = this.colors[alpha === 1 ? 0 : 1];
      c.globalAlpha = alpha;
      c.lineWidth = width * (w / 900);
      c.beginPath();
      this.wave.forEach((v, i) => { const [px, py] = [(i / (this.wave.length - 1)) * w, h / 2 + ((v - 128) / 128) * h * 0.46]; if (i) c.lineTo(px, py); else c.moveTo(px, py); });
      c.stroke();
    }
    c.globalAlpha = 1;
  }

  draw_logo(c, w, h) {
    this.#glow(c, w, h, w / 2, h / 2);
    const size = Math.min(w, h) * (0.42 + this.energy * 0.14);
    for (let ring = 1; ring <= 3; ring++) {
      c.globalAlpha = 0.32 / ring;
      c.strokeStyle = '#fff';
      c.lineWidth = (2 + this.energy * 10) * (w / 900);
      c.beginPath();
      c.arc(w / 2, h / 2, size * (0.72 + ring * 0.17 * (0.6 + this.energy)), 0, Math.PI * 2);
      c.stroke();
    }
    c.globalAlpha = 1;
    if (this.logo instanceof Image) {
      if (this.logo.complete && this.logo.naturalWidth) {
        const fit = size / Math.max(this.logo.naturalWidth, this.logo.naturalHeight);
        const [iw, ih] = [this.logo.naturalWidth * fit, this.logo.naturalHeight * fit];
        c.drawImage(this.logo, (w - iw) / 2, (h - ih) / 2, iw, ih);
      }
    } else if (this.logo) {
      c.font = `${size * 0.7}px "Segoe UI Emoji", sans-serif`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = '#fff';
      c.fillText(this.logo, w / 2, h / 2);
    }
  }
}
