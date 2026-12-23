import type { Position } from "geojson";
import { describe, expect, it } from "vitest";
import {
    build_geojson_lookup,
    lon_span,
    match_region_to_feature,
    painted_country,
    unwrap_ring,
    without_antimeridian_polygons,
    type RegionFeature,
} from "../../src/map-geometry.js";
import type { ParsedRegion } from "../../src/region-codes.js";

/** The ring of a box, west/south to east/north, closed on its first corner. */
const box = (west: number, south: number, east: number, north: number): Position[] => [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
];

const boundary = (iso2: string, name: string, geometry: RegionFeature["geometry"] = null): RegionFeature => ({
    type: "Feature",
    geometry,
    properties: { id: `${iso2}-${name}`, iso2, name, name_norm: name.toLowerCase() },
});

describe("match_region_to_feature", () => {
    const lookup = build_geojson_lookup([
        boundary("DE", "Bayern"),
        boundary("DE", "Baden-Württemberg"),
        boundary("CN", "Hong Kong"),
        boundary("", "Nowhere"),
    ]);
    const subdivision = (country_code: string, subdivision_name: string, gadm_name?: string): ParsedRegion => ({
        kind: "subdivision",
        country_code,
        subdivision_name,
        gadm_name,
        label: "",
    });

    it.each([
        ["the boundary the region table names", subdivision("DE", "Bavaria", "Bayern"), 0],
        ["its own name", subdivision("DE", "Bayern"), 0],
        ["an alias", subdivision("DE", "Bavaria"), 0],
        ["part of a name", subdivision("DE", "Baden"), 1],
        ["the remapping of Hong Kong onto China", subdivision("HK", "Kowloon"), 2],
    ])("finds a boundary by %s", (_how, region, index) => {
        expect(match_region_to_feature(region, lookup, { DE: { bavaria: "Bayern" } })).toBe(index);
    });

    it("finds none for a region without one, or for a whole country", () => {
        expect(match_region_to_feature(subdivision("DE", "Bavaria"), lookup, null)).toBe(-1);
        expect(match_region_to_feature(subdivision("SG", "Central"), lookup, null)).toBe(-1);
        expect(match_region_to_feature({ kind: "country", country_code: "DE", label: "" }, lookup, null)).toBe(-1);
    });
});

describe("painted_country", () => {
    it("paints Hong Kong and Macau on China, and every other country on itself", () => {
        expect(["HK", "MO", "SG", "US"].map(painted_country)).toEqual(["CN", "CN", "SG", "US"]);
    });
});

describe("without_antimeridian_polygons", () => {
    const mainland = [box(-170, 55, -140, 72)];
    const crossing = [box(-179, 51, 179, 53)];

    it("measures how far around the globe a polygon reaches", () => {
        expect(lon_span(mainland)).toBe(30);
        expect(lon_span(crossing)).toBe(358);
    });

    it("drops only the polygons that cross", () => {
        const alaska = boundary("US", "Alaska", { type: "MultiPolygon", coordinates: [mainland, crossing] });
        expect(without_antimeridian_polygons(alaska)?.geometry).toEqual({ type: "MultiPolygon", coordinates: [mainland] });
    });

    it("drops a boundary that is nothing else, or has no geometry", () => {
        expect(without_antimeridian_polygons(boundary("RU", "Chukot", { type: "Polygon", coordinates: crossing }))).toBeNull();
        expect(
            without_antimeridian_polygons(boundary("RU", "Chukot", { type: "MultiPolygon", coordinates: [crossing] }))
        ).toBeNull();
        expect(without_antimeridian_polygons(boundary("AQ", "Nowhere"))).toBeNull();
    });

    it("hands back a boundary with nothing to drop as it is", () => {
        const bayern = boundary("DE", "Bayern", { type: "Polygon", coordinates: [box(9, 47, 14, 51)] });
        expect(without_antimeridian_polygons(bayern)).toBe(bayern);
    });
});

describe("unwrap_ring", () => {
    it("leaves a ring that does not cross the antimeridian alone", () => {
        expect(unwrap_ring(box(9, 47, 14, 51))).toEqual(box(9, 47, 14, 51));
    });

    it("carries a crossing ring on past 180°", () => {
        const longitudes = unwrap_ring([[170, 60], [-170, 60], [-170, 70], [170, 70], [170, 60]]).map(([lon]) => lon);
        expect(longitudes.slice(0, 5)).toEqual([170, 190, 190, 170, 170]);
    });

    it("closes a ring that goes round a pole along it", () => {
        const ring = unwrap_ring([[-180, -80], [-60, -75], [60, -75], [180, -80], [-180, -80]]);
        expect(ring.slice(-3)).toEqual([[180, -90], [-180, -90], [-180, -80]]);
    });
});
