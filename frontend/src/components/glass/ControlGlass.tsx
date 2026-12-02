import { useEffect, useRef, useState } from 'react';
import type { GlassView, Spring } from './vendor/engine';
import { paintOptions } from './paint-navigation';

type Box = { x: number; y: number; w: number; h: number };
type Props = { kind: 'dock' | 'switch'; value: string | number | boolean };

// The canvas is decoration. Native buttons/inputs own activation and saved state.
// One shared renderer, loaded after first paint, serves every visible control.
export default function ControlGlass({ kind, value }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const syncRef = useRef<(() => void) | null>(null);
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    const preferences = ['(prefers-reduced-motion: reduce)', '(prefers-reduced-transparency: reduce)', '(prefers-contrast: more)', '(forced-colors: active)'].map(query => matchMedia(query));
    const update = () => setAllowed(!document.hidden && !preferences.some(pref => pref.matches));
    preferences.forEach(pref => pref.addEventListener('change', update));
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      preferences.forEach(pref => pref.removeEventListener('change', update));
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  useEffect(() => {
    if (!allowed) return;
    const canvas = canvasRef.current;
    const root = canvas?.parentElement;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !root || !ctx) return;
    let disposed = false;
    let cleanup = () => {};
    import('./vendor/engine').then(({ getGlassEngine, stepSpring, SPRINGS, clamp, lerp }) => {
      if (disposed) return;
      const engine = getGlassEngine();
      if (!engine) { canvas.dataset.glassFallback = 'true'; return; }
      let active = false;
      let pressed = false;
      let pointerId: number | null = null;
      let downX = 0;
      let downY = 0;
      let target: Box | null = null;
      const x: Spring = { x: 0, v: 0 };
      const y: Spring = { x: 0, v: 0 };
      const w: Spring = { x: 0, v: 0 };
      const h: Spring = { x: 0, v: 0 };
      const open: Spring = { x: 0, v: 0 };
      const place = (b: Box) => {
        x.x = b.x; y.x = b.y; w.x = b.w; h.x = b.h;
        x.v = y.v = w.v = h.v = 0;
      };
      const stop = () => {
        active = pressed = false;
        pointerId = null;
        open.x = open.v = 0;
        if (target) place(target);
        delete root.dataset.glassMoving;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      };
      const measure = (): Box | null => {
        const base = root.getBoundingClientRect();
        if (kind === 'dock') {
          const selected = root.querySelector<HTMLElement>('[aria-current="page"]');
          if (!selected) return null;
          const rect = selected.getBoundingClientRect();
          return { x: rect.left - base.left + rect.width / 2, y: root.clientHeight / 2, w: rect.width, h: root.clientHeight - 12 };
        }
        const input = root.querySelector('input');
        const track = root.querySelector<HTMLElement>('.more-switch-track');
        if (!input || !track) return null;
        const rect = track.getBoundingClientRect();
        return { x: rect.left - base.left + 3 + 17 + (input.checked ? 22 : 0), y: rect.top - base.top + rect.height / 2, w: 34, h: 26 };
      };
      const sync = () => {
        const next = measure();
        if (!target || !next || !view.visible) {
          target = next; stop();
        } else if (Math.abs(target.x - next.x) > .5 || Math.abs(target.y - next.y) > .5) {
          active = true;
          target = next;
        }
        view.dirty = true;
        engine.wake();
      };
      const view: GlassView = {
        canvas, ctx, dirty: true, visible: false, choices: false,
        step: (dt, still) => {
          if (!active || !target) return false;
          if (still) { stop(); return false; }
          const a = stepSpring(x, target.x, SPRINGS.slide, dt);
          const b = stepSpring(y, target.y, SPRINGS.slide, dt);
          const c = stepSpring(w, target.w, SPRINGS.slide, dt);
          const d = stepSpring(h, target.h, SPRINGS.slide, dt);
          const traveling = Math.abs(x.x - target.x) > target.w * .06;
          const e = stepSpring(open, pressed || traveling ? 1 : 0, SPRINGS.press, dt);
          if (!(a || b || c || d || e) && !pressed) stop();
          return a || b || c || d || e;
        },
        lens: () => {
          if (!active || !target) return null;
          const p = clamp(open.x, -.12, 1.15);
          const clear = clamp(open.x);
          const frost = 1 - clear;
          const padX = 18;
          const padTop = 20;
          const padBottom = 45;
          const unit = h.x / 80;
          const box = root.getBoundingClientRect();
          const tint = kind === 'dock' ? [0.96, 0.90, 0.93] : [1, 1, 1];
          return {
            left: -padX, top: -padTop, width: root.offsetWidth + padX * 2, height: root.offsetHeight + padTop + padBottom,
            unit, cx: padX + x.x, cy: padTop + y.x,
            hx: w.x / 2 * (1 + .12 * p), hy: h.x / 2 * (1 + .35 * p), radius: 999,
            bodyX: 0, bevel: lerp(80 * .42, 62 * .9, clear),
            shadow: .12 * lerp(.55, 1, clear), shadowSoftness: 34 * .9, shadowOffset: 22 * .9,
            strength: clear, color: tint as [number, number, number], surface: [0.984, 0.965, 0.945], edgeClear: 0,
            refraction: {
              paint: (back, front) => {
                back.translate(padX, padTop); front.translate(padX, padTop);
                back.fillStyle = '#f6efea';
                back.fillRect(-padX, -padTop, root.offsetWidth + padX * 2, root.offsetHeight + padTop + padBottom);
                if (kind === 'dock') {
                  paintOptions(back, front, root, () => {
                    if (!disposed) { view.dirty = true; engine.wake(); }
                  });
                } else {
                  const track = root.querySelector<HTMLElement>('.more-switch-track');
                  if (!track) return;
                  const r = track.getBoundingClientRect();
                  back.fillStyle = getComputedStyle(track).backgroundColor;
                  back.beginPath();
                  back.roundRect(r.left - box.left, r.top - box.top, r.width, r.height, r.height / 2);
                  back.fill();
                }
              },
              refract: lerp(6, kind === 'dock' ? 20 : 37, clear) * .9 * lerp(.06, 1, clear), magnify: (kind === 'dock' ? .06 : .12) * clear, dispersion: .06 * clear,
              blurCenter: lerp(.35, 4, frost), blurEdge: lerp(2.2, 4, frost), frost,
            },
            cursorLight: true, pointerLight: false, screenX: box.left + x.x, screenY: box.top + y.x,
          };
        },
        drawn: () => { if (active) root.dataset.glassMoving = ''; },
        lost: () => { stop(); delete root.dataset.glassReady; canvas.dataset.glassFallback = 'true'; },
      };
      const release = () => {
        pointerId = null; pressed = false;
        view.dirty = true; engine.wake();
      };
      const down = (event: PointerEvent) => {
        const button = event.target instanceof Element ? event.target.closest('button, input') : null;
        // The flower keeps its existing tap/hold gesture. No glass gesture sends an action.
        if (event.button !== 0 || !button || button.matches(':disabled, .fl-voice-petal') || !target || !view.visible) return;
        if (kind === 'dock' && button.getAttribute('aria-current') !== 'page') return;
        pointerId = event.pointerId; downX = event.clientX; downY = event.clientY;
        pressed = active = true;
        view.dirty = true; engine.wake();
      };
      const move = (event: PointerEvent) => {
        if (event.pointerId === pointerId && Math.hypot(event.clientX - downX, event.clientY - downY) > 8) release();
      };
      const up = (event: PointerEvent) => { if (event.pointerId === pointerId) release(); };
      const blur = () => { stop(); view.dirty = true; engine.wake(); };
      root.addEventListener('pointerdown', down, { passive: true });
      window.addEventListener('pointermove', move, { passive: true });
      window.addEventListener('pointerup', up, { passive: true });
      window.addEventListener('pointercancel', up, { passive: true });
      window.addEventListener('blur', blur);
      const io = new IntersectionObserver(([entry]) => {
        view.visible = entry.isIntersecting;
        if (!view.visible) stop();
        else { view.dirty = true; engine.wake(); }
      });
      io.observe(root);
      const ro = new ResizeObserver(() => { target = measure(); stop(); view.dirty = true; engine.wake(); });
      ro.observe(root);
      target = measure(); if (target) place(target);
      syncRef.current = sync;
      root.dataset.glassReady = '';
      engine.add(view);
      cleanup = () => {
        stop(); engine.remove(view); io.disconnect(); ro.disconnect();
        root.removeEventListener('pointerdown', down);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        window.removeEventListener('blur', blur);
        syncRef.current = null;
        delete root.dataset.glassReady;
        canvas.width = canvas.height = 0;
      };
    }).catch(() => { if (!disposed) canvas.dataset.glassFallback = 'true'; });
    return () => { disposed = true; cleanup(); };
  }, [allowed, kind]);
  useEffect(() => { syncRef.current?.(); }, [value]);
  return allowed ? <canvas ref={canvasRef} className="fl-refracting-lens" data-glass-kind={kind} aria-hidden="true" /> : null;
}
