/**
 * The region map's geometry: which boundary a region of the summaries is drawn
 * as, and how the boundaries and the world under them are readied for a map
 * that is drawn flat.  Everything here is pure, taking what it reads as
 * arguments; loading the boundaries and drawing them is up to plots.ts.
 */

import type { Feature, Geometry, Position } from "geojson";
import { feature as topojsonFeature, mesh as topojsonMesh } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import { normalize_region_name, type ParsedRegion } from "./region-codes.js";

/** One GADM boundary.  A few carry no geometry. */
export type RegionFeature = Feature<Geometry | null, { id: string | number; iso2: string; name: string; name_norm: string }>;

/** Where each boundary is in the list of them. */
export interface GeojsonLookup {
    /** By "iso2/normalized name". */
    by_name: Record<string, number>;
    /** Every normalized name of a country, by its iso2 code. */
    by_country: Record<string, Array<[name: string, index: number]>>;
}

// Build lookups from "iso2/normalized name" to feature index for fast matching.
// The names are normalized here as well as on the way in, so that a boundary
// GADM spells with an accent is still found by a summary that spells it without.
export function build_geojson_lookup(features: RegionFeature[]): GeojsonLookup {
    const by_name: GeojsonLookup["by_name"] = {};
    const by_country: GeojsonLookup["by_country"] = {};
    features.forEach((feature, idx) => {
        const iso2 = feature.properties.iso2;
        const name_norm = normalize_region_name(feature.properties.name_norm);
        if (iso2 && name_norm && name_norm.length > 1) {
            const key = `${iso2}/${name_norm}`;
            by_name[key] = idx;
            if (!by_country[iso2]) by_country[iso2] = [];
            by_country[iso2].push([name_norm, idx]);
        }
    });
    return { by_name, by_country };
}

// Country remapping for special cases (e.g., HK → CN/Hong Kong)
const COUNTRY_REMAPPING = {
    'HK': ['CN', 'Hong Kong'],
    'MO': ['CN', 'Macau'],
    'SG': ['SG', null],
    'MK': ['MK', null],
    'XK': ['XK', null],
    'NU': ['NU', null],
    'MQ': ['MQ', null],
    'CW': ['CW', null],
    'MV': ['MV', null],
} as const;

/** The country whose boundaries a country's traffic is painted on: GADM files Hong Kong and Macau under China. */
export function painted_country(country_code: string): string {
    return country_code in COUNTRY_REMAPPING
        ? COUNTRY_REMAPPING[country_code as keyof typeof COUNTRY_REMAPPING][0]
        : country_code;
}

/**
 * The index of the boundary a region is drawn as, or -1 where it has none.
 * `aliases` maps, per country, a normalized name to the one GADM uses.
 */
export function match_region_to_feature(
    parsed: ParsedRegion,
    lookup: GeojsonLookup,
    aliases: Record<string, Record<string, string>> | null,
): number {
    if (parsed.kind !== "subdivision") return -1;
    let country_code = parsed.country_code;
    let subdivision_name = parsed.subdivision_name;

    // An ISO 3166-2 code whose boundary the generated table already knows needs
    // no matching by name: the two datasets were reconciled by coordinate when
    // the table was built, including where they divide a country differently.
    if (parsed.gadm_name && !(country_code in COUNTRY_REMAPPING)) {
        const generated_key = `${country_code}/${normalize_region_name(parsed.gadm_name)}`;
        if (generated_key in lookup.by_name) return lookup.by_name[generated_key];
    }

    // Apply country remapping
    if (country_code in COUNTRY_REMAPPING) {
        const [new_cc, fixed_region] = COUNTRY_REMAPPING[country_code as keyof typeof COUNTRY_REMAPPING];
        if (fixed_region) {
            country_code = new_cc;
            subdivision_name = fixed_region;
        } else {
            return -1; // Aggregate to country level, skip
        }
    }

    const norm_name = normalize_region_name(subdivision_name);

    // Try direct normalized match
    const direct_key = `${country_code}/${norm_name}`;
    if (direct_key in lookup.by_name) return lookup.by_name[direct_key];

    // Try alias match
    if (aliases?.[country_code]) {
        const aliased = aliases[country_code][norm_name];
        if (aliased) {
            const alias_key = `${country_code}/${normalize_region_name(aliased)}`;
            if (alias_key in lookup.by_name) return lookup.by_name[alias_key];
        }
    }

    // Try partial/substring match as last resort
    if (lookup.by_country[country_code]) {
        for (const [feat_norm, feat_idx] of lookup.by_country[country_code]) {
            if (norm_name.length > 3 && (feat_norm.includes(norm_name) || norm_name.includes(feat_norm))) {
                return feat_idx;
            }
        }
    }

    return -1;
}

/** How far around the globe one polygon reaches, in degrees of longitude. */
export function lon_span(polygon: Position[][]): number {
    let west = Infinity, east = -Infinity;
    for (const [longitude] of polygon.flat()) {
        if (longitude < west) west = longitude;
        if (longitude > east) east = longitude;
    }
    return east - west;
}

// A polygon reaching more than half way around the globe is one that
// crosses the antimeridian, which Plotly fills across the whole width
// of the map rather than across the strait it really spans.  Only such
// polygons are dropped: measuring a whole feature instead took Alaska
// off the map for the sake of its Aleutian islands, mainland and all,
// and left a hole in the United States.
export function without_antimeridian_polygons(feature: RegionFeature): RegionFeature | null {
    const geometry = feature.geometry;
    if (!geometry) return null;
    if (geometry.type === "Polygon") {
        return lon_span(geometry.coordinates) > 180 ? null : feature;
    }
    if (geometry.type !== "MultiPolygon") return feature;
    const kept = geometry.coordinates.filter((polygon) => lon_span(polygon) <= 180);
    if (kept.length === 0) return null;
    if (kept.length === geometry.coordinates.length) return feature;
    return { ...feature, geometry: { ...geometry, coordinates: kept } };
}

/**
 * A ring of [longitude, latitude] points made continuous across the
 * antimeridian.  The data is drawn on a sphere, where a ring may step from 179°
 * to -179°; MapLibre draws in the plane, where that step would cross the whole
 * map, so each such step is unwound into longitudes beyond ±180° instead, which
 * MapLibre draws on the neighboring copy of the world.  A ring that comes back
 * a whole turn round goes round a pole (Antarctica's), and is closed along it.
 */
export function unwrap_ring(ring: Position[]): Position[] {
    let offset = 0;
    const unwrapped = ring.map((point, i) => {
        if (i > 0) {
            const step = point[0] - ring[i - 1][0];
            if (step > 180) offset -= 360;
            else if (step < -180) offset += 360;
        }
        return [point[0] + offset, point[1]];
    });
    if (offset === 0) return unwrapped;
    const pole = Math.sign(unwrapped[0][1]) * 90;
    const first = unwrapped[0];
    const last = unwrapped[unwrapped.length - 1];
    return [...unwrapped, [last[0], pole], [first[0], pole], first];
}

/** Natural Earth's land, made continuous across the antimeridian, and country borders. */
export function world_basemap_geometry(topology: Topology): { land: object; borders: object } {
    const land = topojsonFeature(topology, topology.objects.land as GeometryCollection);
    for (const { geometry } of land.features) {
        if (geometry.type === "MultiPolygon") {
            geometry.coordinates = geometry.coordinates.map((polygon) => polygon.map(unwrap_ring));
        }
    }
    const borders = {
        type: "Feature",
        properties: {},
        geometry: topojsonMesh(topology, topology.objects.countries as GeometryCollection, (a, b) => a !== b),
    };
    return { land, borders };
}
