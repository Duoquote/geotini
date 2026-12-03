// OpenLayers: a feature format for geotini strings, built on ol/format/GeoJSON.
//
//   import GeoJSON from 'ol/format/GeoJSON.js';
//   import { createGeotiniFormat } from '@duoquote/geotini/openlayers';
//   const Geotini = createGeotiniFormat({ GeoJSON });
//   const format = new Geotini({ precision: 6, featureProjection: 'EPSG:3857' });
//   const feature = format.readFeature(str);     // any geometry type
//   const back = format.writeFeature(feature);   // a string again
//
// The factory takes ol's GeoJSON class from you instead of importing ol, so
// geotini has no runtime dependency on it. The class it returns extends that
// GeoJSON class: strings go in and out where GeoJSON text or objects would,
// and the rest is ol's own code, projections included (dataProjection is
// EPSG:4326, as geotini strings are always longitude and latitude).
//
// Decoder options go in the constructor under `decode`, apart from encode's
// options, because `checksum` means something else on each side.
//
// Strings carry geometry only: properties, ids and feature names are left
// out when writing. writeFeatures writes one GeometryCollection string, even
// for one feature. ol has no empty geometries: an empty Point, LineString,
// Polygon or MultiPoint reads as null, and drops out of a collection.
/* @ts-self-types="../types/openlayers.d.ts" */
import { encode, decode } from './geotini.js';

const KEYS = ['precision', 'zPrecision', 'mPrecision', 'checksum', 'favor'];

/** A subclass of the ol/format/GeoJSON class you pass that reads and writes geotini strings. */
export function createGeotiniFormat({ GeoJSON }) {
  return class GeotiniFormat extends GeoJSON {
    /**
     * ol GeoJSON's options (featureProjection, geometryName, ...) plus
     * encode's: precision, zPrecision, mPrecision, checksum and favor, and
     * `decode`: decode's options (checksum, maxLength, maxPositions) for
     * every string read.
     */
    constructor(options = {}) {
      super(options);
      this.encodeOptions = {};
      for (const k of KEYS) if (options[k] !== undefined) this.encodeOptions[k] = options[k];
      this.decodeOptions = options.decode;
    }
    readGeometry(source, options) {
      return super.readGeometry(typeof source == 'string' ? decode(source, this.decodeOptions) : source, options);
    }
    readFeature(source, options) {
      return super.readFeature(typeof source == 'string' ? { type: 'Feature', geometry: decode(source, this.decodeOptions), properties: null } : source, options);
    }
    /** One feature from a string, one per string from an array, or what ol's GeoJSON reads from anything else. */
    readFeatures(source, options) {
      if (typeof source == 'string') return [this.readFeature(source, options)];
      if (Array.isArray(source) && source.every((s) => typeof s == 'string')) return source.map((s) => this.readFeature(s, options));
      return super.readFeatures(source, options);
    }
    writeGeometry(geometry, options) {
      return encode(this.writeGeometryObject(geometry, options), this.encodeOptions);
    }
    writeFeature(feature, options) {
      const g = feature.getGeometry();
      if (!g) throw new TypeError('The feature has no geometry');
      return this.writeGeometry(g, options);
    }
    writeFeatures(features, options) {
      const geometries = features.map((f) => f.getGeometry()).filter(Boolean).map((g) => this.writeGeometryObject(g, options));
      return encode({ type: 'GeometryCollection', geometries }, this.encodeOptions);
    }
  };
}

