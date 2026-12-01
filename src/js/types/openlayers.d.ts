// Types for @duoquote/geotini/openlayers. Structural, so they don't depend
// on ol's types and work for JSR too.
/**
 * OpenLayers: a feature format for geotini strings, a subclass of the
 * ol/format/GeoJSON class you pass. ol isn't imported.
 *
 * ```js
 * import GeoJSON from 'ol/format/GeoJSON.js';
 * import { createGeotiniFormat } from '@duoquote/geotini/openlayers';
 * const format = new (createGeotiniFormat({ GeoJSON }))({ precision: 6, featureProjection: 'EPSG:3857' });
 * const feature = format.readFeature(str);
 * ```
 *
 * @module
 */
import type { EncodeOptions } from './index.d.ts';


/** ol GeoJSON's constructor options plus encode's. */
export type GeotiniFormatOptions = EncodeOptions & Record<string, unknown>;

/**
 * Returns a subclass of `GeoJSON` that reads geotini strings where GeoJSON
 * text or objects go (readGeometry, readFeature, readFeatures, which also
 * takes an array of strings) and writes strings (writeGeometry,
 * writeFeature, and writeFeatures as one GeometryCollection string).
 */
export function createGeotiniFormat<C extends new (options?: any) => any>(classes: { GeoJSON: C }): new (options?: GeotiniFormatOptions) => InstanceType<C> & {
  /** The encode options this format writes with. */
  readonly encodeOptions: EncodeOptions;
  writeGeometry(geometry: any, options?: object): string;
  writeFeature(feature: any, options?: object): string;
  writeFeatures(features: any[], options?: object): string;
};
