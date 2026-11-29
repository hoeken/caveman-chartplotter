// Boat-wide chart selection (plugin config): which local charts the web app
// may offer, and whether only one of them shows at a time. These are set once
// by whoever administers the plugin — like the custom boat icon — because
// they curate what every screen aboard sees, including MFDs that reach the
// app without a login and so can't store per-identity preferences.
//
// The config form needs the chart catalog to offer its checkboxes, but the
// catalog belongs to a charts provider plugin and is only reachable
// asynchronously, while plugin.schema() must answer synchronously. So the
// catalog is cached here: refreshed on start and on every schema request,
// with the form showing the most recent snapshot.

// Mirrors the web app's chart handling (ui/js/ChartLayers.js): only XYZ raster
// charts are shown there, so only those are offered here, keyed and labeled
// the same way so the saved identifiers match what the web app filters on.
export function chartEntry(chart) {
  if (!chart || typeof chart !== "object")
    return null;
  if (chart.type && chart.type !== "tilelayer")
    return null;
  const url = chart.url || chart.tilemapUrl;
  if (typeof url !== "string" || !url.includes("{z}"))
    return null;

  const rawName = typeof chart.name === "string" ? chart.name.trim() : "";
  const name = rawName && rawName !== "Unnamed map"
    ? rawName
    : chart.identifier || rawName || "Chart";
  const id = typeof chart.identifier === "string" && chart.identifier
    ? chart.identifier
    : name;
  return { id, name };
}

// Catalog object (as returned by the resources API) → sorted [{ id, name }].
export function chartEntries(charts) {
  if (!charts || typeof charts !== "object")
    return [];
  const seen = new Set();
  const out = [];
  for (const chart of Object.values(charts)) {
    const entry = chartEntry(chart);
    if (!entry || seen.has(entry.id))
      continue;
    seen.add(entry.id);
    out.push(entry);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// The chart-selection settings as the web app receives them (riding along on
// GET /ui-config). Anything malformed in the saved options falls back to the
// unchanged, pre-feature behavior: every chart listed, freely combinable.
export function chartSelectionFrom(config = {}) {
  const visible = Array.isArray(config.visibleCharts)
    ? config.visibleCharts.filter((id) => typeof id === "string" && id)
    : [];
  return {
    singleChart: config.singleChart === true,
    restrictCharts: config.restrictCharts === true,
    visibleCharts: visible,
  };
}

export class ChartCatalog {
  constructor(app) {
    this.app = app;
    this.entries = [];
    this._pending = null;
    this._retryTimer = null;
  }

  // Refresh on plugin start. The charts provider is another plugin that may
  // start after this one (or still be scanning its chart folder), so an empty
  // first answer is retried a few times; once charts arrive, or the delays
  // run out, the per-schema-request refresh takes over.
  warmUp(delaysMs = [5000, 15000, 30000, 60000]) {
    this.stop();
    const attempt = (remaining) => {
      this.refresh().then((entries) => {
        if (entries.length || remaining.length === 0 || this._stopped)
          return;
        this._retryTimer = setTimeout(() => attempt(remaining.slice(1)), remaining[0]);
        // A pending retry must not keep the server (or a test run) alive.
        this._retryTimer.unref?.();
      });
    };
    this._stopped = false;
    attempt(delaysMs);
  }

  stop() {
    this._stopped = true;
    if (this._retryTimer)
      clearTimeout(this._retryTimer);
    this._retryTimer = null;
  }

  // Fetch the catalog through the server's resources API. Never rejects: no
  // charts provider (or a provider error) just leaves the last snapshot in
  // place. Concurrent calls share one request.
  refresh() {
    if (this._pending)
      return this._pending;
    const api = this.app.resourcesApi;
    if (!api || typeof api.listResources !== "function")
      return Promise.resolve(this.entries);
    this._pending = Promise.resolve()
      .then(() => api.listResources("charts", {}))
      .then((charts) => {
        this.entries = chartEntries(charts);
        return this.entries;
      })
      .catch((error) => {
        this.app.debug(`chart catalog unavailable: ${error?.message || error}`);
        return this.entries;
      })
      .finally(() => {
        this._pending = null;
      });
    return this._pending;
  }
}
