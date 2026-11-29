import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { chartEntry, chartEntries, chartSelectionFrom, ChartCatalog } from "../src/charts.js";

const raster = (identifier, name, extra = {}) => ({
  identifier,
  name,
  type: "tilelayer",
  url: `/signalk/v1/api/resources/charts/${identifier}/{z}/{x}/{y}`,
  ...extra,
});

describe("chartEntry", () => {
  test("keys a raster chart by identifier and labels it by name", () => {
    assert.deepEqual(chartEntry(raster("sat-a", "Sat A")), { id: "sat-a", name: "Sat A" });
  });

  test("labels an 'Unnamed map' by its identifier, like the web app", () => {
    assert.deepEqual(chartEntry(raster("fiji", "Unnamed map")), { id: "fiji", name: "fiji" });
  });

  test("skips charts the web app can't show", () => {
    assert.equal(chartEntry(raster("wms", "WMS", { type: "WMS" })), null);
    assert.equal(chartEntry({ identifier: "x", name: "x", url: "/no/template" }), null);
    assert.equal(chartEntry(null), null);
  });

  test("accepts the legacy tilemapUrl", () => {
    assert.deepEqual(
      chartEntry({ identifier: "old", name: "Old", tilemapUrl: "/t/{z}/{x}/{y}" }),
      { id: "old", name: "Old" },
    );
  });
});

describe("chartEntries", () => {
  test("sorts by name and drops unsupported and duplicate charts", () => {
    const entries = chartEntries({
      b: raster("b", "Bravo"),
      a: raster("a", "Alpha"),
      w: raster("w", "Weather", { type: "mapstyleJSON" }),
      dup: raster("a", "Alpha again"),
    });
    assert.deepEqual(entries, [
      { id: "a", name: "Alpha" },
      { id: "b", name: "Bravo" },
    ]);
  });

  test("tolerates a missing catalog", () => {
    assert.deepEqual(chartEntries(undefined), []);
  });
});

describe("chartSelectionFrom", () => {
  test("defaults to the unchanged behavior", () => {
    assert.deepEqual(chartSelectionFrom(), {
      singleChart: false,
      restrictCharts: false,
      visibleCharts: [],
    });
  });

  test("only accepts real booleans and non-empty string identifiers", () => {
    assert.deepEqual(
      chartSelectionFrom({ singleChart: "yes", restrictCharts: true, visibleCharts: ["a", 3, "", "b"] }),
      { singleChart: false, restrictCharts: true, visibleCharts: ["a", "b"] },
    );
    assert.deepEqual(chartSelectionFrom({ visibleCharts: "a" }).visibleCharts, []);
  });
});

describe("ChartCatalog", () => {
  const appWith = (listResources) => ({
    debug: () => {},
    resourcesApi: listResources ? { listResources } : undefined,
  });

  test("caches the catalog from the resources API", async () => {
    const calls = [];
    const catalog = new ChartCatalog(
      appWith(async (type, params) => {
        calls.push([type, params]);
        return { a: raster("a", "Alpha") };
      }),
    );
    assert.deepEqual(catalog.entries, []);
    await catalog.refresh();
    assert.deepEqual(catalog.entries, [{ id: "a", name: "Alpha" }]);
    assert.deepEqual(calls, [["charts", {}]]);
  });

  test("keeps the last snapshot when the provider fails", async () => {
    let fail = false;
    const catalog = new ChartCatalog(
      appWith(async () => {
        if (fail)
          throw new Error("no provider");
        return { a: raster("a", "Alpha") };
      }),
    );
    await catalog.refresh();
    fail = true;
    await assert.doesNotReject(catalog.refresh());
    assert.deepEqual(catalog.entries, [{ id: "a", name: "Alpha" }]);
  });

  test("shares one request between concurrent refreshes", async () => {
    let count = 0;
    const catalog = new ChartCatalog(
      appWith(async () => {
        count++;
        return {};
      }),
    );
    await Promise.all([catalog.refresh(), catalog.refresh()]);
    assert.equal(count, 1);
  });

  test("is a no-op on a server without the resources API", async () => {
    const catalog = new ChartCatalog(appWith(null));
    assert.deepEqual(await catalog.refresh(), []);
  });
});

describe("ChartCatalog.warmUp", () => {
  const raster2 = (id) => ({ identifier: id, name: id, type: "tilelayer", url: `/c/${id}/{z}/{x}/{y}` });

  test("retries an empty catalog until charts arrive", async () => {
    let calls = 0;
    let thirdCall;
    const reachedThird = new Promise((resolve) => (thirdCall = resolve));
    const catalog = new ChartCatalog({
      debug: () => {},
      resourcesApi: {
        listResources: async () => {
          if (++calls < 3)
            return {};
          thirdCall();
          return { a: raster2("a") };
        },
      },
    });
    catalog.warmUp([1, 1, 1, 1]);
    // Wait for the third attempt itself, not a fixed delay; refresh() then
    // joins that in-flight request, so it settles once its result is cached.
    await reachedThird;
    await catalog.refresh();
    assert.equal(calls, 3);
    assert.deepEqual(catalog.entries, [{ id: "a", name: "a" }]);
    catalog.stop();
  });

  test("stop() cancels pending retries", async () => {
    let calls = 0;
    const catalog = new ChartCatalog({
      debug: () => {},
      resourcesApi: { listResources: async () => (calls++, {}) },
    });
    catalog.warmUp([20, 20]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    catalog.stop();
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(calls, 1);
  });
});
