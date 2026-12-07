// Numbers the tiler and the map must agree on. They are in a file of their
// own so that the page can read them without loading the tiler.

/** Units across a tile. */
export const EXTENT = 4096;
/** Tile units kept around each tile, so a circle or a line on an edge isn't cut. */
export const BUFFER = 64;
/** The deepest tiles made. The map stretches these when it zooms in further. */
export const MAX_ZOOM = 18;
/**
 * The highest density class a point of a tile can have. A class is twice
 * the binary logarithm of the points per 16 by 16 px around the point: 24
 * is 4,096 of them.
 */
export const DENSITY_MAX = 24;
