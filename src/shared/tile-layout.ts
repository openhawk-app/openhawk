export const GRID_COLUMNS = 12;
export const MAX_CELL = 1_000_000;
export const TILE = { w: 6, h: 5 };

export const layoutAt = (index: number, top = 0) => ({
  sm: {
    x: (index % 2) * TILE.w,
    y: top + Math.floor(index / 2) * TILE.h,
    ...TILE,
  },
});
