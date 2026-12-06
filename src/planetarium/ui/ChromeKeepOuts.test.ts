import { describe, expect, it } from 'vitest';
import { MINI_LABEL_KEEP_OUT_MARGIN_PX } from '../map/miniChart';
import { chromeKeepOuts, type ChromeBox } from './ChromeKeepOuts';

const box = (left: number, top: number, width: number, height: number, shown = true): ChromeBox =>
  ({ left, top, width, height, shown });

const M = MINI_LABEL_KEEP_OUT_MARGIN_PX;

describe('chromeKeepOuts', () => {
  it('grows each box by the corner chart\'s keep-out margin', () => {
    expect(chromeKeepOuts([box(16, 12, 90, 22)], 0, 0)).toEqual([
      { x: 16 - M, y: 12 - M, w: 90 + 2 * M, h: 22 + 2 * M },
    ]);
  });

  it('measures from the canvas\'s top-left, not the viewport\'s', () => {
    expect(chromeKeepOuts([box(116, 62, 90, 22)], 100, 50)).toEqual([
      { x: 16 - M, y: 12 - M, w: 90 + 2 * M, h: 22 + 2 * M },
    ]);
  });

  it('skips chrome that is not showing: zero size (display: none) or faded out', () => {
    const out = chromeKeepOuts([
      box(0, 0, 0, 0),
      box(10, 10, 120, 0),
      box(500, 14, 110, 28, false),
      box(1200, 14, 220, 38),
    ], 0, 0);
    expect(out).toEqual([{ x: 1200 - M, y: 14 - M, w: 220 + 2 * M, h: 38 + 2 * M }]);
  });

  it('returns nothing for no chrome', () => {
    expect(chromeKeepOuts([], 0, 0)).toEqual([]);
  });
});
