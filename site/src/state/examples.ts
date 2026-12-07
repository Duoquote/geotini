// Small geometries to start from. The building is the one in the repository
// README; the others are made up around real places.

export interface Example {
  label: string;
  geojson: unknown;
}

export const examples: Example[] = [
  {
    label: 'Point',
    geojson: { type: 'Point', coordinates: [13.40495, 52.52001] },
  },
  {
    label: 'Building',
    geojson: {
      type: 'Polygon',
      coordinates: [
        [
          [14.42267, 50.085635],
          [14.422729, 50.085679],
          [14.42269, 50.085718],
          [14.422664, 50.085719],
          [14.422621, 50.085681],
          [14.42267, 50.085635],
        ],
      ],
    },
  },
  {
    label: 'Polygon with a hole',
    geojson: {
      type: 'Polygon',
      coordinates: [
        [
          [2.33644, 48.86103],
          [2.33851, 48.86159],
          [2.33812, 48.86232],
          [2.33603, 48.86176],
          [2.33644, 48.86103],
        ],
        [
          [2.33689, 48.86143],
          [2.33676, 48.86167],
          [2.33772, 48.86193],
          [2.33785, 48.86169],
          [2.33689, 48.86143],
        ],
      ],
    },
  },
  {
    label: 'Track with elevation',
    geojson: {
      type: 'LineString',
      coordinates: [
        [7.65861, 45.97637, 2582.4],
        [7.65912, 45.97689, 2596.1],
        [7.65987, 45.97722, 2611.8],
        [7.66054, 45.97781, 2630.2],
        [7.66098, 45.97853, 2652.7],
        [7.66171, 45.97902, 2671.3],
        [7.66263, 45.97934, 2688.9],
        [7.66338, 45.97991, 2710.5],
        [7.66379, 45.98064, 2733.0],
      ],
    },
  },
  {
    label: 'Two polygons',
    geojson: {
      type: 'MultiPolygon',
      coordinates: [
        [
          [
            [-122.42305, 37.82687],
            [-122.42181, 37.82742],
            [-122.42112, 37.82663],
            [-122.42238, 37.82611],
            [-122.42305, 37.82687],
          ],
        ],
        [
          [
            [-122.37843, 37.81021],
            [-122.36627, 37.80834],
            [-122.36281, 37.81482],
            [-122.37102, 37.81763],
            [-122.37843, 37.81021],
          ],
        ],
      ],
    },
  },
];
