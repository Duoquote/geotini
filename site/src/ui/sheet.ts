// The bottom sheet: on phones the panel sits over the bottom of the map and
// is dragged between three heights by its grab area. On larger screens this
// does nothing and the panel is a column beside the map.
//
// Only the grab area (the handle and the summary) drags the sheet. The body
// scrolls like any other, and the map under the sheet never sees a touch
// that started on it, so the two don't fight over a gesture.

import { effect, signal } from '@preact/signals';
import { isPhone, keyboard, mapCover } from '../state/ui.ts';

export type Snap = 'peek' | 'half' | 'full';

const ORDER: Snap[] = ['peek', 'half', 'full'];

/** Where the sheet rests. It starts half open, so the first screen shows the input. */
export const snap = signal<Snap>('half');

/** One step up or down, for the keyboard. */
export function step(direction: 1 | -1): void {
  const next = ORDER[ORDER.indexOf(snap.value) + direction];
  if (next) snap.value = next;
}

// A touch that moves less than this is a tap.
const TAP = 6;
// Pixels per millisecond at release that count as a flick.
const FLICK = 0.5;

/** Wires the sheet up. Returns what undoes it. */
export function attachSheet(app: HTMLElement, panel: HTMLElement, grab: HTMLElement): () => void {
  const root = document.documentElement;
  let heights: Record<Snap, number> = { peek: 0, half: 0, full: 0 };
  let current = 0;

  const measure = (): void => {
    const bar = app.querySelector('.bar');
    const top = bar ? bar.getBoundingClientRect().bottom : 0;
    const full = Math.max(0, Math.round(app.getBoundingClientRect().bottom - top));
    const inset = parseFloat(getComputedStyle(panel).paddingBottom) || 0;
    const peek = Math.min(full, Math.round(grab.getBoundingClientRect().height + inset));
    heights = { peek, half: Math.max(peek, Math.round(full / 2)), full };
  };

  // The map keeps its attribution and its view above the sheet up to the
  // half height. Past that the sheet covers the map on purpose.
  const set = (height: number, settled: boolean): void => {
    current = height;
    const cover = Math.min(height, heights.half);
    root.style.setProperty('--sheet-h', `${height}px`);
    root.style.setProperty('--sheet-cover', `${cover}px`);
    if (settled) mapCover.value = cover;
  };

  const settle = (): void => {
    // Subscribes the effect below to both signals.
    const phone = isPhone.value;
    const at = snap.value;
    if (drag?.moved) return;
    if (!phone) {
      root.style.removeProperty('--sheet-h');
      root.style.removeProperty('--sheet-cover');
      mapCover.value = 0;
      return;
    }
    measure();
    set(heights[at], true);
  };

  let drag: { id: number; y: number; height: number; moved: boolean } | null = null;
  const stopEffect = effect(settle);

  // With a keyboard up, what is left of the screen is about half of it, and
  // a sheet at half of that shows a line or two of the box that is typed
  // in. So the sheet takes all of it while the keyboard is there and the
  // focus is in the panel, and goes back to where it was after.
  let before: Snap | null = null;
  const stopKeyboard = effect(() => {
    const up = keyboard.value;
    if (!isPhone.peek()) return;
    if (up && before === null && panel.contains(document.activeElement)) {
      before = snap.peek();
      snap.value = 'full';
      // The field that is typed in, once the sheet has its new height.
      requestAnimationFrame(() => document.activeElement?.scrollIntoView({ block: 'nearest' }));
    } else if (!up && before !== null) {
      snap.value = before;
      before = null;
    }
  });
  // The summary's height changes with its text, and the viewport with the
  // keyboard and the orientation.
  const observer = new ResizeObserver(() => settle());
  observer.observe(app);
  observer.observe(grab);

  let samples: { t: number; y: number }[] = [];
  let frame = 0;
  let pending = 0;

  // A button inside the grab area (Cancel, while a file is read) is pressed,
  // not dragged, and a tap on it doesn't open or close the sheet.
  const onControl = (e: Event): boolean =>
    e.target instanceof Element && e.target.closest('[data-no-drag]') !== null;

  const onDown = (e: PointerEvent): void => {
    if (!isPhone.value || e.button !== 0 || onControl(e)) return;
    measure();
    drag = { id: e.pointerId, y: e.clientY, height: current, moved: false };
    samples = [{ t: e.timeStamp, y: e.clientY }];
    try {
      grab.setPointerCapture(e.pointerId);
    } catch {
      // The pointer is gone already, or isn't one the browser can hold:
      // the drag goes on for as long as it stays over the grab area.
    }
  };

  const onMove = (e: PointerEvent): void => {
    if (drag?.id !== e.pointerId) return;
    const dy = drag.y - e.clientY;
    if (!drag.moved) {
      if (Math.abs(dy) < TAP) return;
      drag.moved = true;
      app.classList.add('app--dragging');
    }
    samples.push({ t: e.timeStamp, y: e.clientY });
    if (samples.length > 6) samples.shift();
    pending = Math.min(heights.full, Math.max(heights.peek, drag.height + dy));
    // One write per frame, however often the pointer reports.
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (drag) set(pending, false);
    });
  };

  const onUp = (e: PointerEvent): void => {
    if (drag?.id !== e.pointerId) return;
    const { moved } = drag;
    drag = null;
    cancelAnimationFrame(frame);
    frame = 0;
    app.classList.remove('app--dragging');
    if (!moved) return;
    // Let go slowly, the sheet goes to the nearest height. Let go fast, it
    // goes to the next height in the direction of the flick, however short
    // the flick was.
    const first = samples[0];
    const last = samples[samples.length - 1];
    let velocity = 0;
    if (first && last && last.t > first.t) velocity = (first.y - last.y) / (last.t - first.t);
    let best: Snap = 'peek';
    if (Math.abs(velocity) >= FLICK) {
      const up = velocity > 0;
      best = up ? 'full' : 'peek';
      for (const s of up ? [...ORDER].reverse() : ORDER) {
        if (up ? heights[s] > pending : heights[s] < pending) best = s;
      }
    } else {
      for (const s of ORDER) {
        if (Math.abs(heights[s] - pending) < Math.abs(heights[best] - pending)) best = s;
      }
    }
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 0);
    if (snap.value === best) settle();
    else snap.value = best;
  };

  // A tap on the grab area, or Enter on the handle, opens and closes. It
  // listens on the way down to the target: a button in the grab area may
  // be gone from the page once its own handler has run, and then nothing
  // could tell that the tap was on it.
  let suppressClick = false;
  const onClick = (e: MouseEvent): void => {
    if (!isPhone.value || suppressClick || onControl(e)) return;
    snap.value = snap.value === 'peek' ? 'half' : 'peek';
  };

  const onKey = (e: KeyboardEvent): void => {
    if (!isPhone.value) return;
    if (e.key === 'ArrowUp') step(1);
    else if (e.key === 'ArrowDown') step(-1);
    else return;
    e.preventDefault();
  };

  // Focus that lands in a body the sheet is hiding opens the sheet.
  const onFocus = (e: FocusEvent): void => {
    if (!isPhone.value || snap.value !== 'peek') return;
    if (e.target instanceof Node && !grab.contains(e.target)) snap.value = 'half';
  };

  grab.addEventListener('pointerdown', onDown);
  grab.addEventListener('pointermove', onMove);
  grab.addEventListener('pointerup', onUp);
  grab.addEventListener('pointercancel', onUp);
  grab.addEventListener('click', onClick, true);
  grab.addEventListener('keydown', onKey);
  panel.addEventListener('focusin', onFocus);

  return () => {
    stopEffect();
    stopKeyboard();
    observer.disconnect();
    cancelAnimationFrame(frame);
    grab.removeEventListener('pointerdown', onDown);
    grab.removeEventListener('pointermove', onMove);
    grab.removeEventListener('pointerup', onUp);
    grab.removeEventListener('pointercancel', onUp);
    grab.removeEventListener('click', onClick, true);
    grab.removeEventListener('keydown', onKey);
    panel.removeEventListener('focusin', onFocus);
  };
}
