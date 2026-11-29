// SignalK can serve local raster charts (MBTiles, SAS.Planet exports, etc.)
// through its resources API. This module fetches the chart catalog from
// /signalk/v2/api/resources/charts and turns each raster chart into a Leaflet
// tile layer the app adds to the layer control as a toggleable overlay — so a
// detailed local chart draws on top of the satellite/OSM base within its
// bounds, while the base still fills the map everywhere else.
//
// Only XYZ raster charts (type "tilelayer") are handled. WMS charts and vector
// styles (mapstyleJSON, which would need a WebGL renderer — see SeascapeLoader)
// are skipped. loadChartLayers never rejects: a missing charts plugin, an auth
// error, or an unsupported chart just yields fewer (or zero) layers, never a
// broken startup. Unlike Seascape it needs no special engine support, so local
// charts also work on the Chromium 69 MFDs.

// Local charts draw in their own Leaflet pane, stacked above the tile pane —
// where the base maps and the Seascape bathymetry overlay live — but below the
// marker pane that holds the vessel markers. A
// dedicated pane guarantees a local chart always draws on top of the base and
// Seascape (and stays there when the user switches base maps, which re-inserts
// base tiles into the tile pane), without depending on fragile z-index ordering
// between siblings inside the single shared tile pane — where Seascape's
// transform-positioned WebGL canvas would otherwise win. ChartPlotter creates
// this pane on the map before any chart layer is added.
export const CHART_PANE = "chartPane";
// Above tilePane (200: base maps + Seascape) and below overlayPane (400) and
// markerPane (600: vessel markers).
export const CHART_PANE_Z_INDEX = 350;

// SAS.Planet and similar tools export charts with a literal "Unnamed map" name;
// in that case the identifier ("Fiji_Nanuku-Passage") is the more useful label
// for the layer control.
function chartLabel(chart) {
  const name = typeof chart.name === "string" ? chart.name.trim() : "";
  if (name && name !== "Unnamed map")
    return name;
  return chart.identifier || name || "Chart";
}

// Convert a v2 charts catalog entry into a Leaflet tile-layer spec
// ({ id, name, url, options }), or null when the chart isn't an XYZ raster
// layer we can render. `id` is the catalog identifier (falling back to the
// label), the stable key the per-user show/hide preference is stored under
// (the `charts` ui-config map). Kept free of any `L` reference so it's
// unit-testable without Leaflet.
export function chartToLayerSpec(chart) {
  if (!chart || typeof chart !== "object")
    return null;

  // Only XYZ raster tile layers are supported. WMS and vector-style charts are
  // skipped; a missing type is tolerated as long as the URL is a tile template.
  if (chart.type && chart.type !== "tilelayer")
    return null;

  // v2 exposes the tile template as `url`; older shapes used `tilemapUrl`.
  const url = chart.url || chart.tilemapUrl;
  if (!url || !url.includes("{z}"))
    return null;

  const options = { pane: CHART_PANE };

  // bounds is [west, south, east, north]; Leaflet wants [[S, W], [N, E]].
  // Bounding the layer stops it requesting (404) tiles outside the coverage.
  if (Array.isArray(chart.bounds) && chart.bounds.length === 4) {
    const [w, s, e, n] = chart.bounds;
    options.bounds = [[s, w], [n, e]];
  }
  if (Number.isFinite(chart.minzoom))
    options.minZoom = chart.minzoom;
  if (Number.isFinite(chart.maxzoom)) {
    // Cap real tile requests at the chart's max, but let Leaflet upscale those
    // tiles when the user zooms in tighter, instead of blanking the layer.
    options.maxNativeZoom = chart.maxzoom;
    options.maxZoom = 23;
  }
  if (typeof chart.attribution === "string" && chart.attribution)
    options.attribution = chart.attribution;

  const name = chartLabel(chart);
  const id =
    typeof chart.identifier === "string" && chart.identifier
      ? chart.identifier
      : name;
  return { id, name, url, options };
}

// Fetch the chart catalog and build a Leaflet tile layer for each raster chart.
// Resolves to an array of { id, name, layer }; never rejects.
export function loadChartLayers(signalK) {
  return signalK
    .fetchCharts()
    .then((charts) => {
      if (!charts || typeof charts !== "object")
        return [];
      const layers = [];
      for (const chart of Object.values(charts)) {
        const spec = chartToLayerSpec(chart);
        if (!spec)
          continue;
        layers.push({
          id: spec.id,
          name: spec.name,
          layer: L.tileLayer(spec.url, spec.options),
        });
      }
      return layers;
    })
    .catch((error) => {
      console.warn("Local charts unavailable:", error);
      return [];
    });
}

// Boat-wide chart selection from the plugin config (riding along on
// /ui-config as `chartSelection`). With restrictCharts on, only the charts
// ticked under visibleCharts are loaded and listed at all.
export function isChartOffered(id, selection) {
  if (!selection || selection.restrictCharts !== true)
    return true;
  return Array.isArray(selection.visibleCharts) && selection.visibleCharts.includes(id);
}

// "Only one chart at a time" mode: which of the charts listed for the current
// view should be the one on the map. The user's pick wins whenever it's in
// view; otherwise the chart already showing stays (so panning doesn't flip
// between equivalents); otherwise the first listed by name. Null when nothing
// is listed. `listed` holds { id, name } entries (any extra fields ride along).
export function pickSingleChart(listed, preferredId, currentId) {
  if (!Array.isArray(listed) || listed.length === 0)
    return null;
  const byId = (id) => (id ? listed.find((c) => c.id === id) : undefined);
  return (
    byId(preferredId) ||
    byId(currentId) ||
    [...listed].sort((a, b) => a.name.localeCompare(b.name))[0]
  );
}
