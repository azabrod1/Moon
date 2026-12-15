/**
 * The HUD's chrome as keep-outs for the body labels: the wordmark, the action
 * cluster, the bottom bar, the Paused badge and the tour card. The label
 * layers sit under all of them, so a name whose box lands on one is drawn
 * underneath it (a moon at Jupiter across the wordmark, Titan under the
 * cluster at Saturn). Every label pass (planets, moons, the Sun) already
 * takes a list of keep-outs for the corner chart's rectangle, and these join
 * that list under the same rule: a label whose box lands on a keep-out is
 * hidden, never moved. That holds for the nav target and the hover reveal
 * too, so an off-screen target pinned to the margin under the wordmark has
 * no name until it clears.
 *
 * The boxes come from the real elements, since they differ between desktop
 * and phone and sit inside the safe-area insets: getBoundingClientRect, made
 * relative to the canvas, the frame the label passes place names in. Those
 * names are already placed through the lens (projectSphereToScreen) and the
 * chrome is drawn over the finished picture, so both are output CSS px and
 * the overlap test needs no warp. Each box grows by the corner chart's own
 * margin (writeMiniKeepOut), so a name never touches the chrome's edge.
 *
 * An element counts only while it shows. A zero-size box (display: none) is
 * skipped. The badge and the card fade by a `.visible` class and keep their
 * size while hidden, so they count only while they carry it.
 *
 * Measuring forces a layout, so it runs only after something changed: the
 * window or one of the elements resized (ResizeObserver), one of them changed
 * class (the fade, which no resize reports), or one finished a transition of
 * its own (the fade's few-px slide settles after the class change was
 * measured).
 */
import { writeMiniKeepOut, type MiniChartRect } from '../map/miniChart';
import type { LabelRect } from '../planetLabelPlacement';

/** One piece of chrome as measured: its viewport box in CSS px, and whether
 *  it is showing at all. */
export interface ChromeBox {
  left: number;
  top: number;
  width: number;
  height: number;
  shown: boolean;
}

/** The keep-outs for `boxes`, in CSS px from the canvas's top-left at
 *  (`canvasLeft`, `canvasTop`) in the viewport: hidden and zero-size boxes
 *  are skipped, the rest grown by the corner chart's keep-out margin. */
export function chromeKeepOuts(
  boxes: readonly ChromeBox[],
  canvasLeft: number,
  canvasTop: number,
): LabelRect[] {
  const out: LabelRect[] = [];
  const rect: MiniChartRect = { left: 0, top: 0, width: 0, height: 0 };
  for (const box of boxes) {
    if (!box.shown || box.width <= 0 || box.height <= 0) continue;
    rect.left = box.left - canvasLeft;
    rect.top = box.top - canvasTop;
    rect.width = box.width;
    rect.height = box.height;
    out.push(writeMiniKeepOut(rect, { x: 0, y: 0, w: 0, h: 0 }));
  }
  return out;
}

interface ChromeItem {
  el: HTMLElement;
  /** Hidden by losing `.visible` (visibility and opacity), not by display. */
  fadesByClass: boolean;
}

/** The chrome the labels keep out of, and how each one hides. */
const CHROME: ReadonlyArray<{ selector: string; fadesByClass: boolean }> = [
  { selector: '#top-bar h1', fadesByClass: false },
  { selector: '#planetarium-actions', fadesByClass: false },
  { selector: '#planetarium-bottom-bar', fadesByClass: false },
  { selector: '#planetarium-pause-badge', fadesByClass: true },
  { selector: '#tutorial-card', fadesByClass: true },
];

export class ChromeKeepOuts {
  private readonly items: ChromeItem[] = [];
  private rects: LabelRect[] = [];
  private dirty = true;

  constructor() {
    const markDirty = () => { this.dirty = true; };
    const resizes = typeof ResizeObserver === 'function' ? new ResizeObserver(markDirty) : null;
    const classes = typeof MutationObserver === 'function' ? new MutationObserver(markDirty) : null;
    for (const { selector, fadesByClass } of CHROME) {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el) continue;
      this.items.push({ el, fadesByClass });
      resizes?.observe(el);
      classes?.observe(el, { attributes: true, attributeFilter: ['class'] });
      // Only the element's own transitions: its children's (a button's hover)
      // bubble here too and move nothing.
      const settled = (e: Event) => { if (e.target === el) this.dirty = true; };
      el.addEventListener('transitionend', settled);
      el.addEventListener('transitioncancel', settled);
    }
    window.addEventListener('resize', markDirty);
  }

  /** The keep-outs in `canvas`'s CSS px, measured again only if something
   *  changed since the last call. */
  current(canvas: HTMLElement): readonly LabelRect[] {
    if (this.dirty) {
      this.dirty = false;
      const origin = canvas.getBoundingClientRect();
      const boxes: ChromeBox[] = this.items.map(({ el, fadesByClass }) => {
        const r = el.getBoundingClientRect();
        const shown = !fadesByClass || el.classList.contains('visible');
        return { left: r.left, top: r.top, width: r.width, height: r.height, shown };
      });
      this.rects = chromeKeepOuts(boxes, origin.left, origin.top);
    }
    return this.rects;
  }
}
