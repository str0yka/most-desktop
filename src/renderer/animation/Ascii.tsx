import { useLayoutEffect, useRef } from 'react';

interface Point {
  x: number;
  y: number;
}

interface Cell extends Point {
  mask: number;
  glyph: string;
  phase: number;
  bands: number;
  ripple: number;
}

interface Field {
  refresh(): void;
  dispose(): void;
}

export function Ascii({ connected }: { connected: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fieldRef = useRef<Field>(null);
  const connectedRef = useRef(connected);

  useLayoutEffect(() => {
    connectedRef.current = connected;
    fieldRef.current?.refresh();
  }, [connected]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const field = mountAsciiField(canvas, () => connectedRef.current);
    fieldRef.current = field;
    return () => {
      field?.dispose();
      fieldRef.current = null;
    };
  }, []);

  return <canvas ref={canvasRef} className="next-ascii" aria-hidden="true" />;
}

function mountAsciiField(canvas: HTMLCanvasElement, isConnected: () => boolean): Field | null {
  const drawing = canvas.getContext("2d");
  const parent = canvas.parentElement;
  const app = parent?.closest<HTMLElement>("#app");
  if (!drawing || !parent || !app) return null;
  const context = drawing;
  const section = parent;
  const body = document.body;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const strength = () => isConnected() ? (body.dataset.layout === "glass" ? .50 : 1) : 0;
  const cellWidth = 9;
  const cellHeight = 10;
  const glyphs = "...::+*x";
  const frameInterval = 32;
  const points: Cell[] = [];
  const pointer = { x: 0, y: 0, strength: 0 };
  let target: Point | null = null;
  let width = 0;
  let height = 0;
  let frame: number | null = null;
  let lastFrame = 0;
  let time = .65;
  let targetSignal = strength();
  let signal = targetSignal;

  function fade(value: number) {
    const clipped = Math.max(0, Math.min(1, value));
    return clipped * clipped * (3 - 2 * clipped);
  }

  function paint() {
    context.clearRect(0, 0, width, height);

    const threshold = .35 - .17 * signal;
    const contrast = .31 + .48 * signal;
    for (const point of points) {
      const { x, y, mask, phase, bands, ripple, glyph } = point;
      const wave = .60 * Math.sin(bands - time * 1.1) +
        .27 * Math.sin(ripple + time * .8) + .13 * Math.sin(phase - time * .55);
      const dx = x - pointer.x;
      const dy = y - pointer.y;
      const focus = pointer.strength * fade(1 - (dx * dx + dy * dy) / (102 * 102));
      const density = .48 + wave * .27 + phase * .012 + focus * .26;
      const visibility = fade((density - threshold) / .34);
      if (visibility === 0) continue;

      const drawX = Math.min(width - cellWidth / 2, Math.max(cellWidth / 2, x + dx * focus * .065));
      const drawY = Math.min(height - cellHeight / 2, Math.max(cellHeight / 2, y + dy * focus * .065));
      context.globalAlpha = mask * visibility * Math.min(.92, contrast + focus * .24);
      context.fillText(glyph, drawX, drawY);
    }
  }

  function animate(now: number) {
    frame = requestAnimationFrame(animate);
    const elapsed = now - lastFrame;
    if (elapsed < frameInterval) return;
    lastFrame = now;
    const seconds = Math.min(elapsed, 85) / 1000;
    signal += (targetSignal - signal) * (1 - Math.exp(-seconds / .22));
    time += seconds * (.40 + .55 * signal);

    if (target) {
      pointer.x += (target.x - pointer.x) * .32;
      pointer.y += (target.y - pointer.y) * .32;
    }
    const strength = target ? 1 : 0;
    pointer.strength += (strength - pointer.strength) * .24;
    paint();
  }

  function resize() {
    const button = section.querySelector(".next-power");
    if (!button) return;

    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const power = button.getBoundingClientRect();
    const centerX = power.left - bounds.left + power.width / 2;
    const centerY = power.top - bounds.top + power.height / 2;
    const radius = power.width / 2;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    width = bounds.width;
    height = bounds.height;
    const pixelWidth = Math.round(width * scale);
    const pixelHeight = Math.round(height * scale);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.font = "600 9px Consolas, monospace";
    context.textAlign = "center";
    context.textBaseline = "middle";
    points.length = 0;

    const rows = Math.floor(height / cellHeight);
    const columns = Math.floor(width / cellWidth);
    for (let row = 0; row < rows; row++) {
      const y = (row + .5) * height / rows;
      for (let column = 0; column < columns; column++) {
        const x = (column + .5) * width / columns;
        const distance = Math.hypot(x - centerX, y - centerY);
        const mask = fade((distance - radius - 4) / 25);
        if (mask < .025) continue;

        const seed = (column * 73 + row * 137 + column * row * 3) % 97;
        points.push({
          x, y, mask,
          glyph: glyphs[seed % glyphs.length],
          phase: seed / 15.5,
          bands: x * .064 + y * .045 + Math.sin(y * .043) * 1.2,
          ripple: distance * .077 - y * .056,
        });
      }
    }

    refresh();
  }

  function pointAt(event: PointerEvent) {
    if (event.pointerType === "touch" || reducedMotion.matches || document.hidden) return;

    const bounds = canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) {
      releasePointer();
      return;
    }

    target = { x, y };
    if (pointer.strength < .02) Object.assign(pointer, target);
  }

  function releasePointer() {
    target = null;
  }

  function refresh() {
    targetSignal = strength();
    if (document.hidden || reducedMotion.matches) {
      stopAnimation();
      target = null;
    }
    if (document.hidden) return;

    if (reducedMotion.matches) {
      pointer.strength = 0;
      signal = targetSignal;
    } else if (frame === null) {
      lastFrame = performance.now();
      frame = requestAnimationFrame(animate);
    }

    context.fillStyle = getComputedStyle(canvas).getPropertyValue("--next-ascii-ink").trim();
    paint();
  }

  function stopAnimation() {
    if (frame === null) return;
    cancelAnimationFrame(frame);
    frame = null;
  }

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  resizeObserver.observe(section);
  app.addEventListener("pointermove", pointAt);
  app.addEventListener("pointerleave", releasePointer);
  const appearanceObserver = new MutationObserver(refresh);
  appearanceObserver.observe(body, { attributeFilter: ["data-accent", "data-layout"] });
  document.addEventListener("visibilitychange", refresh);
  reducedMotion.addEventListener("change", refresh);
  resize();

  return {
    refresh,
    dispose() {
      stopAnimation();
      resizeObserver.disconnect();
      appearanceObserver.disconnect();
      document.removeEventListener("visibilitychange", refresh);
      reducedMotion.removeEventListener("change", refresh);
      app.removeEventListener("pointermove", pointAt);
      app.removeEventListener("pointerleave", releasePointer);
      context.clearRect(0, 0, width, height);
    },
  };
}
