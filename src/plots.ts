import {
    setUrlParam,
    color_with_alpha,
    parse_by_day_tsv,
    parse_by_asset_type_per_week_tsv,
    aggregate_by_timebin,
    undetermined_bytes_per_week,
    format_bytes as format_bytes_pure,
    scaled_metric,
    format_ratio,
    exclude_testing_dandisets,
    METRIC_LABELS,
    RAW_PLOT_METRICS,
    SCALED_PLOT_METRICS,
    PER_DANDISET_METRIC_ORDER,
    histogram_metrics_for,
    default_histogram_metric,
    validate_plot_metric,
    format_metric_value,
    metric_unit_label,
    histogram_plot_title,
} from "./utils.js";
import {
    escape_html,
    make_cumulative,
    fetchWithRetry,
    apply_view_mode,
    apply_geo_view_mode,
    default_choropleth_view,
    default_points_view,
    hover_label_position,
    derive_data_source_urls,
    render_sortable_table,
    render_totals_summary,
    parse_dandiset_titles_jsonl,
    parse_dandiset_numbers_jsonl,
    fetch_maybe_gzipped_text,
    format_dandiset_label,
} from "./plot-helpers.js";
import {
    normalize_region_name,
    parse_region_key,
    type RegionInfo,
    type ParsedRegion,
} from "./region-codes.js";
import { load as loadYaml } from "js-yaml";
import Plotly from "plotly.js-dist-min";
import { feature as topojsonFeature, mesh as topojsonMesh } from "topojson-client";
// Natural Earth's land and country borders at 1:110m (public domain), the world
// the region map is drawn over.
import WORLD_TOPOLOGY from "world-atlas/countries-110m.json";

declare const __APP_VERSION__: string;
declare const __GIT_HASH__: string;

// ── Theme helpers (mirrors :root CSS variables in styles.css) ───────────────
const DARK_THEME = {
    bg:            '#1a1a2e',
    surface:       '#16213e',
    border:        '#2a2a4a',
    text:          '#e0e0e0',
    textSecondary: '#a0a0b0',
    accent:        '#53a8b6',
    // The region map's basemap
    mapWater:      '#111a31',
    mapLand:       '#222c48',
    mapBorder:     '#3a4670',
};

const LIGHT_THEME = {
    bg:            '#f5f7fa',
    surface:       '#ffffff',
    border:        '#d1d9e0',
    text:          '#1a1a2e',
    textSecondary: '#5a6580',
    accent:        '#53a8b6',
    mapWater:      '#dbe4ec',
    mapLand:       '#f7f8fa',
    mapBorder:     '#c3cdd8',
};

// Media query used to detect the OS / browser dark-mode preference.
const PREFERS_DARK_MQ = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

// Tracks whether the page is currently in dark mode; initialised from
// localStorage (or browser preference) in initTheme() on DOMContentLoaded.
let IS_DARK_MODE = true;

/** Returns the active theme colour object. */
function getTheme() {
    return IS_DARK_MODE ? DARK_THEME : LIGHT_THEME;
}

// Plotly's default 100px top margin is room for a title; this is enough without one.
const TITLELESS_TOP_MARGIN_PX = 24;

/**
 * Mutates `layout` in-place to apply the current theme colours and returns it.
 * Axis overrides are merged so callers can still add axis-specific options.
 */
function applyTheme(layout: Partial<Plotly.Layout>): Partial<Plotly.Layout> {
    const theme = getTheme();
    layout.paper_bgcolor = theme.surface;
    layout.plot_bgcolor  = theme.surface;
    layout.font = Object.assign({ color: theme.text }, layout.font || {});

    const axisDefaults = {
        showgrid:      SHOW_GRID_LINES,
        gridcolor:     theme.border,
        linecolor:     theme.border,
        zerolinecolor: theme.border,
        tickfont:      { color: theme.textSecondary },
        titlefont:     { color: theme.textSecondary },
    };
    if (layout.xaxis) Object.assign(layout.xaxis, { ...axisDefaults, ...layout.xaxis });
    if (layout.yaxis) Object.assign(layout.yaxis, { ...axisDefaults, ...layout.yaxis });

    // Having axes is what tells the two plots from the maps, which keep their titles.
    if (!SHOW_PLOT_TITLES && (layout.xaxis || layout.yaxis)) {
        delete layout.title;
        layout.margin = { t: TITLELESS_TOP_MARGIN_PX, ...layout.margin };
    }
    return layout;
}

// ── Shared Plotly config ─────────────────────────────────────────────────────
// Replaces the default PNG camera button with a paired group containing both
// PNG and SVG download buttons, keeping them side-by-side in the modebar, and
// adds a "view source data" button that opens the plot's backing file on
// GitHub (the target is read from the plot element's data-source-data-url
// attribute, set via set_plot_source_url() at each render site).
const PLOTLY_CONFIG: Partial<Plotly.Config> = {
    modeBarButtonsToRemove: ['toImage' as Plotly.ModeBarDefaultButtons],
    modeBarButtonsToAdd: [
        [
            {
                name: 'Download plot as PNG',
                icon: Plotly.Icons.camera,
                click: (gd: Plotly.PlotlyHTMLElement) => {
                    Plotly.downloadImage(gd, { format: 'png', filename: gd.id || 'dandi-plot' } as Plotly.DownloadImgopts);
                },
            },
            {
                name: 'Download plot as SVG',
                icon: {
                    // Material Design "file_download" arrow icon
                    width: 24,
                    height: 24,
                    path: 'M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z',
                },
                click: (gd: Plotly.PlotlyHTMLElement) => {
                    Plotly.downloadImage(gd, { format: 'svg', filename: gd.id || 'dandi-plot' } as Plotly.DownloadImgopts);
                },
            },
        ] as any,
        [
            {
                name: 'View source data on GitHub',
                icon: {
                    // Material Design "database" (stacked cylinder) icon
                    width: 24,
                    height: 24,
                    path: 'M12 3C7.58 3 4 4.79 4 7s3.58 4 8 4 8-1.79 8-4-3.58-4-8-4zM4 9v3c0 2.21 3.58 4 8 4s8-1.79 8-4V9c0 2.21-3.58 4-8 4s-8-1.79-8-4zm0 5v3c0 2.21 3.58 4 8 4s8-1.79 8-4v-3c0 2.21-3.58 4-8 4s-8-1.79-8-4z',
                },
                click: (gd: Plotly.PlotlyHTMLElement) => {
                    const url = (gd as unknown as HTMLElement).dataset.sourceDataUrl;
                    if (url) window.open(url, '_blank', 'noopener');
                },
            },
        ] as any,
    ],
};

/**
 * Records the source-data file behind a plot on its container element, so the
 * shared "View source data on GitHub" modebar button knows where to link.
 * Prefers the version-tracked GitHub file view when the URL can be derived
 * from a raw.githubusercontent.com URL; falls back to the URL as given.
 */
function set_plot_source_url(plot_element_id: string, raw_url: string) {
    const element = document.getElementById(plot_element_id);
    if (!element) return;
    const { file } = derive_data_source_urls(raw_url);
    element.dataset.sourceDataUrl = file ?? raw_url;
}

/**
 * Reads the saved theme preference from localStorage.  When no preference has
 * been saved yet, falls back to the browser / OS setting via
 * `prefers-color-scheme`.  Applies the resolved theme to the <html> element,
 * updates IS_DARK_MODE, and registers a media-query listener so the page
 * automatically follows OS theme changes as long as the user has not chosen an
 * explicit override.
 * Call once on page load before any plots are rendered.
 *
 * NOTE: The defaulting logic (anything other than 'light' → dark) must stay
 * in sync with the inline anti-FOUC script in index.html <head>.
 */
function initTheme() {
    const saved = localStorage.getItem('theme');
    if (saved === 'dark' || saved === 'light') {
        IS_DARK_MODE = saved === 'dark';
    } else {
        IS_DARK_MODE = PREFERS_DARK_MQ ? PREFERS_DARK_MQ.matches : true;
    }
    document.documentElement.setAttribute('data-theme', IS_DARK_MODE ? 'dark' : 'light');
    syncThemeToggleIcon();

    // When no explicit preference is stored, keep in sync with OS theme changes.
    if (PREFERS_DARK_MQ) {
        PREFERS_DARK_MQ.addEventListener('change', (e) => {
            if (localStorage.getItem('theme')) return; // user override takes precedence
            IS_DARK_MODE = e.matches;
            document.documentElement.setAttribute('data-theme', IS_DARK_MODE ? 'dark' : 'light');
            syncThemeToggleIcon();
        });
    }
}

/**
 * Flips the active theme, persists it to localStorage, updates the <html>
 * attribute, and re-renders all visible plots so they adopt the new colours.
 */
function toggleTheme() {
    IS_DARK_MODE = !IS_DARK_MODE;
    const theme = IS_DARK_MODE ? 'dark' : 'light';
    localStorage.setItem('theme', theme);
    document.documentElement.setAttribute('data-theme', theme);
    syncThemeToggleIcon();

    // Re-render all plots with the new theme colours
    const selector = document.getElementById('dandiset_selector') as HTMLSelectElement | null;
    if (selector) {
        const id = selector.value;
        load_over_time_plot(id);
        load_histogram(id);
        load_cloud_histograms(id);
        load_geographic_heatmap(id);
    }
}

/** Updates the toggle button icon to reflect the current theme. */
function syncThemeToggleIcon() {
    const btn = document.getElementById('theme_toggle_btn') as HTMLElement | null;
    if (!btn) return;
    if (IS_DARK_MODE) {
        // Currently dark → clicking will switch to light → show sun icon
        btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zm0-13a1 1 0 0 0 1-1V2a1 1 0 1 0-2 0v1a1 1 0 0 0 1 1zm0 14a1 1 0 0 0-1 1v1a1 1 0 1 0 2 0v-1a1 1 0 0 0-1-1zm10-5a1 1 0 0 0 0-2h-1a1 1 0 1 0 0 2h1zM3 12a1 1 0 0 0-1-1H1a1 1 0 1 0 0 2h1a1 1 0 0 0 1-1zm15.36-6.36a1 1 0 0 0 0-1.41l-.71-.71a1 1 0 0 0-1.41 1.41l.71.71a1 1 0 0 0 1.41 0zM6.05 17.95a1 1 0 0 0-1.41 0l-.71.71a1 1 0 1 0 1.41 1.41l.71-.71a1 1 0 0 0 0-1.41zm12.02 2.12-.71-.71a1 1 0 0 0-1.41 1.41l.71.71a1 1 0 0 0 1.41-1.41zM5.34 5.64a1 1 0 0 0-1.41-1.41l-.71.71a1 1 0 1 0 1.41 1.41l.71-.71z"/></svg>';
        btn.setAttribute('aria-label', 'Switch to light mode');
        btn.setAttribute('title', 'Switch to light mode');
    } else {
        // Currently light → clicking will switch to dark → show moon icon
        btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z"/></svg>';
        btn.setAttribute('aria-label', 'Switch to dark mode');
        btn.setAttribute('title', 'Switch to dark mode');
    }
}
// ────────────────────────────────────────────────────────────────────────────

/**
 * Shows or hides the "Group by" control for the over-time plot, and
 * shows/hides the "Dandisets" option based on whether the archive is selected.
 * When a non-archive dandiset is selected, the "Dandisets" option is hidden and
 * any active "dandisets" group-by is reset to "none".
 * The whole control is hidden when the table view is active, along with the
 * "Metric" control it is laid out beside, which the table view hides too: the
 * two are one item of the bar, and hiding them by it leaves no empty item
 * behind to hold a gap, or a row, open in the bar's layout.
 */
function apply_over_time_group_by_visibility() {
    const container = document.getElementById("over_time_metric_group");
    if (!container) return;
    container.style.display = !USE_OVER_TIME_TABLE ? "" : "none";

    const settingsContainer = document.getElementById("ot_settings_container");
    if (settingsContainer) {
        settingsContainer.style.display = !USE_OVER_TIME_TABLE ? "contents" : "none";
        if (USE_OVER_TIME_TABLE) {
            const panel = document.getElementById("ot_settings_panel");
            const btn = document.getElementById("ot_settings_btn") as HTMLButtonElement | null;
            if (panel) {
                panel.classList.remove("open");
                panel.setAttribute("aria-hidden", "true");
            }
            if (btn) btn.setAttribute("aria-expanded", "false");
        }
    }

    const selector = document.getElementById("dandiset_selector") as HTMLSelectElement | null;
    const isArchive = !selector || selector.value === "archive";
    const dandisets_option = document.querySelector('#over_time_group_by option[value="dandisets"]');
    if (dandisets_option) {
        (dandisets_option as HTMLOptionElement).hidden = !isArchive;
    }

    // If "dandisets" was selected but a non-archive dandiset is now active, reset to "none"
    const groupBySelector = document.getElementById("over_time_group_by") as HTMLSelectElement | null;
    if (!isArchive && groupBySelector && groupBySelector.value === "dandisets") {
        groupBySelector.value = "none";
        OVER_TIME_GROUP_BY = "none";
    }
}

/**
 * Disables the 'Daily' aggregation radio button when grouping by 'asset type',
 * because the underlying data is only available at weekly granularity.
 * If 'Daily' is currently selected, it is automatically switched to 'Weekly'.
 */
function apply_daily_aggregation_restriction() {
    const daily_radio = document.getElementById("aggregation_daily") as HTMLInputElement | null;
    const daily_label = document.querySelector('label[for="aggregation_daily"]') as HTMLElement | null;
    if (!daily_radio) return;

    const restrict = OVER_TIME_GROUP_BY === "asset_type";
    daily_radio.disabled = restrict;
    if (daily_label) {
        daily_label.title = restrict
            ? "Daily data is not available when grouping by asset type"
            : "";
    }

    if (restrict && TIME_AGGREGATION === "daily") {
        TIME_AGGREGATION = "weekly";
        const weekly_radio = document.getElementById("aggregation_weekly") as HTMLInputElement | null;
        if (weekly_radio) weekly_radio.checked = true;
    }
}

/**
 * Restricts the over-time metric selector to "Bytes" while grouping by asset
 * type — the one grouping whose source data carries no other metric.  A
 * selection that is unavailable falls back to "Bytes".
 *
 * Showing it in plot view alone, since the table view lists every metric as a
 * column of its own already, is left to apply_over_time_group_by_visibility():
 * the two controls are hidden by the same view switch, and are hidden together
 * as the one item of the bar they are laid out as.
 */
function apply_over_time_metric_visibility() {
    const bytes_only = OVER_TIME_GROUP_BY === "asset_type";
    if (bytes_only) OVER_TIME_METRIC = "bytes";

    const selector = document.getElementById("over_time_metric") as HTMLSelectElement | null;
    if (!selector) return;
    selector.disabled = bytes_only;
    selector.title = bytes_only ? "Only bytes are available when grouping by asset type" : "";
    selector.value = OVER_TIME_METRIC;
}

/**
 * Whether the histogram is showing Dandisets (the archive-wide selection)
 * rather than the assets of one Dandiset.  An empty selector means its options
 * have not been fetched yet, which is still the archive-wide default; the
 * selection is re-applied once they arrive, so a deep-linked scaled metric is
 * not dropped in the meantime.
 */
function histogram_shows_dandisets(): boolean {
    const selector = document.getElementById("dandiset_selector") as HTMLSelectElement | null;
    return (selector?.value || "archive") === "archive";
}

/**
 * Shows the histogram metric selector only in plot view (its table lists every
 * metric already), and offers the scaled metrics only for the archive-wide
 * selection, whose bars are Dandisets with a known asset count and stored size.
 * Any other selection falls back to its own first metric ("Bytes") when a
 * scaled metric was active.
 */
function apply_histogram_metric_visibility() {
    const container = document.getElementById("histogram_metric_container");
    if (container) container.style.display = USE_HISTOGRAM_TABLE ? "none" : "";

    const is_archive = histogram_shows_dandisets();
    if (!is_archive && SCALED_PLOT_METRICS.includes(HISTOGRAM_METRIC)) {
        HISTOGRAM_METRIC = default_histogram_metric(false);
    }

    const selector = document.getElementById("histogram_metric") as HTMLSelectElement | null;
    if (!selector) return;
    SCALED_PLOT_METRICS.forEach((metric) => {
        const option = selector.querySelector(`option[value="${metric}"]`) as HTMLOptionElement | null;
        if (option) option.hidden = !is_archive;
    });
    // Each selection lists its metrics in the column order of the table beside
    // it, so the dropdown and the table read the same way round.  Re-appending
    // an option moves it to the end, so walking the order sorts the list; the
    // hidden scaled metrics trail the per-asset ones, out of sight.
    const metric_order = is_archive
        ? histogram_metrics_for(true)
        : [...histogram_metrics_for(false), ...SCALED_PLOT_METRICS];
    metric_order.forEach((metric) => {
        const option = selector.querySelector(`option[value="${metric}"]`);
        if (option) selector.appendChild(option);
    });
    selector.value = HISTOGRAM_METRIC;
}

// ────────────────────────────────────────────────────────────────────────────

// Initialise the theme and URL-driven state as early as possible (before plots
// are rendered) so that CSS variables, global flags, and form controls are all
// in sync from the very first paint.  syncFromUrl() is called here instead of
// inside the window "load" handler so it always runs before any async data
// fetch can resolve and trigger the first plot render.
document.addEventListener("DOMContentLoaded", () => {
    initTheme();

    // Set the version tag in the footer
    const versionEl = document.getElementById("site_version");
    if (versionEl) {
        versionEl.textContent = `v${__APP_VERSION__}+${__GIT_HASH__}`;
    }

    // Sync global state and form controls from URL parameters early so that
    // when the data fetch Promise resolves and plots are rendered for the first
    // time, the correct settings (cumulative, group_by, etc.) are already in
    // effect.
    syncFromUrl();

    // Remove the 'preload' class added by the inline <head> script so that CSS
    // transitions are re-enabled for all subsequent user interactions (theme
    // toggle, settings changes, etc.).  Using rAF ensures the class is removed
    // after the browser has committed the initial paint with the correct state.
    window.requestAnimationFrame(() => {
        document.documentElement.classList.remove('preload');
    });
});

// Handle section anchor link clicks: update the URL hash via pushState so the
// address bar reflects the section link, but without triggering a popstate
// event (which would re-render all plots and cause visible flicker).
// Then manually scroll to the target element so the anchor behaves like a
// normal in-page link.
document.addEventListener("DOMContentLoaded", () => {
    document.querySelectorAll(".section-anchor").forEach((anchor) => {
        anchor.addEventListener("click", (e) => {
            e.preventDefault();
            const href = anchor.getAttribute("href");
            window.history.pushState(null, "", href);
            document.querySelector(href!)?.scrollIntoView({ behavior: "smooth" });
        });
    });
});

// URLs for fetching data
// When forking this repo for a different deployment, update BASE_URL to point at the new data repository.
const BASE_URL = "https://raw.githubusercontent.com/dandi/access-summaries/main";
const BASE_TSV_URL = `${BASE_URL}/content/summaries`;

const ARCHIVE_TOTALS_URL = `${BASE_URL}/content/archive_totals.json`;
const ALL_DANDISET_TOTALS_URL = `${BASE_URL}/content/totals.json`;
const REGION_CODES_TO_LATITUDE_LONGITUDE_URL = `${BASE_URL}/content/region_codes_to_coordinates.yaml`;
// Gzipped JSONL, published on the `dist` branch like the two below; the
// plain file on the `derivatives` branch was removed in October 2026.
const DANDISET_ID_TO_TITLE_URL =
    "https://raw.githubusercontent.com/dandi-cache/dandiset-id-to-title/dist/derivatives/dandiset_id_to_title.jsonl.gz";
// Content of each Dandiset (asset count and stored size), used to scale the raw
// usage metrics into per-asset and per-stored-byte rates.  Both are gzipped
// JSONL and are decompressed client-side.
const DANDISET_ID_TO_NUMBER_OF_ASSETS_URL =
    "https://raw.githubusercontent.com/dandi-cache/dandiset-id-to-number-of-assets/dist/derivatives/dandiset_id_to_number_of_assets.jsonl.gz";
const DANDISET_ID_TO_TOTAL_SIZE_URL =
    "https://raw.githubusercontent.com/dandi-cache/dandiset-id-to-total-size/dist/derivatives/dandiset_id_to_total_size.jsonl.gz";

// Landing page for a Dandiset on the DANDI archive.
const DANDI_ARCHIVE_DANDISET_URL = "https://dandiarchive.org/dandiset";

/**
 * Returns the DANDI archive landing-page URL for a Dandiset ID, or null when
 * the ID is not a real Dandiset (for example the "undetermined" bucket, which
 * has no archive page to link to).
 */
function dandiset_archive_url(dandiset_id: unknown): string | null {
    return typeof dandiset_id === "string" && /^\d{6}$/.test(dandiset_id)
        ? `${DANDI_ARCHIVE_DANDISET_URL}/${dandiset_id}`
        : null;
}

interface DandisetTotals {
    total_bytes_sent: number;
    total_number_of_downloads: number;
    total_number_of_requests: number;
    total_number_of_views: number;
    number_of_requesters: number | string;
    number_of_unique_regions: number | string;
    number_of_unique_countries: number | string;
}

let REGION_CODES_TO_LATITUDE_LONGITUDE: Record<string, { latitude: number; longitude: number }> = {};
let ALL_DANDISET_TOTALS: Record<string, DandisetTotals> = {};
// Maps a Dandiset ID to its current title, used to annotate ID displays with a human-readable name.
let DANDISET_TITLES: Record<string, string> = {};
// Maps a Dandiset ID to the number of assets it contains and to its total
// stored size in bytes; both are the denominators of the scaled metrics shown
// in the per-Dandiset table.
let DANDISET_ASSET_COUNTS: Record<string, number> = {};
let DANDISET_TOTAL_SIZES: Record<string, number> = {};
let USE_LOG_SCALE = false;
let SHOW_GRID_LINES = true;
let USE_CUMULATIVE = false;
let USE_OT_LINE_PLOT = false;
let USE_HIST_LINE_PLOT = false;
let USE_BINARY = false;
let USE_STACKED = true;
// Defaults on: the title names the unit the plot is drawn in.
let SHOW_PLOT_TITLES = true;
let GEO_VIEW = "regions";  // "regions" | "points" | "table" | "aws" | "gcp"
// How finely the region map divides the world.  Countries is the default
// because it is the only granularity at which every located byte is drawn:
// traffic that resolves no further than a country has no subdivision to be
// painted in, and that is a sixth of the archive's bytes.
let GEO_RESOLUTION = "countries";  // "countries" | "subdivisions"
let TIME_AGGREGATION = "daily";  // "daily" | "weekly" | "monthly" | "yearly"
let OVER_TIME_GROUP_BY = "none";  // "none" | "dandisets"
// The metric each of the first two plots is drawn in.  The over-time plot has
// the raw metrics only; the per-Dandiset histogram additionally offers the
// scaled ones (see SCALED_PLOT_METRICS), which exist only for that selection.
let OVER_TIME_METRIC = "bytes";  // "bytes" | "views" | "downloads"
// Defaults to the first metric its dropdown offers for the archive-wide
// selection the page opens on, and falls back to the first metric of whichever
// selection is active thereafter (see default_histogram_metric).
let HISTOGRAM_METRIC = default_histogram_metric(true);
let TOP_N_DANDISETS = 8;
let USE_OVER_TIME_TABLE = false;
let USE_HISTOGRAM_TABLE = false;
// Defaults on: a first visit should show research usage, not the testing
// traffic that otherwise leads most of the per-Dandiset metrics.
let IGNORE_TESTING_DANDISETS = true;
let GEOJSON_DATA: { features: any[] } | null = null;
let NAME_ALIASES: Record<string, Record<string, string>> | null = null;
// The region table generated by src/scripts/build-region-info.mjs, which turns
// the ISO 3166 codes of by_region.tsv into names and GADM boundaries.
let REGION_INFO: RegionInfo | null = null;

/** Returns a Plotly hover-text fragment for one metric; empty string if value is NaN. */
const hover_metric = (label: string, value: number): string =>
    isNaN(value) ? "" : `<br>${label}: ${value.toLocaleString()}`;

/** The metrics a hover label lists, in the order they follow the plotted one. */
const HOVER_METRIC_ORDER = ["bytes", "views", "downloads", "requests"];

/** The maps' legend font, scaled to the window's width: 12px on a phone, up to 18px from 1440px wide. */
function colorbar_font() {
    return { size: Math.round(Math.min(18, Math.max(12, window.innerWidth / 80))) };
}

/**
 * Builds the value lines of a hover label: the plotted metric first, so the
 * first value read is always the one the bar's height shows, followed by the
 * remaining metrics for context.  Metrics with no value are left out, and each
 * is formatted in its own units.
 */
function hover_metric_lines(plotted_metric: string, values: Record<string, number | undefined>): string {
    const order = [plotted_metric, ...HOVER_METRIC_ORDER.filter((metric) => metric !== plotted_metric)];
    return order
        .map((metric) => {
            const value = values[metric];
            if (value === undefined || isNaN(value)) return "";
            return `<br>${METRIC_LABELS[metric] ?? metric}: ${format_metric_value(metric, value, USE_BINARY)}`;
        })
        .join("");
}

/**
 * Builds the y-axis options for a plot drawn in `metric`: byte plots get a "B"
 * tick suffix and named decade ticks on a log scale, every other metric is a
 * plain count or ratio.
 */
function build_metric_yaxis(metric: string, tickformat = "~s"): Partial<Plotly.LayoutAxis> {
    const is_bytes = metric === "bytes";
    return {
        type: USE_LOG_SCALE ? "log" : "linear",
        tickformat: USE_LOG_SCALE ? "" : tickformat,
        ticksuffix: USE_LOG_SCALE || !is_bytes ? "" : "B",
        tickvals: USE_LOG_SCALE && is_bytes ? [1000, 1000000, 1000000000, 1000000000000, 1000000000000000] : undefined,
        ticktext: USE_LOG_SCALE && is_bytes ? ["KB", "MB", "GB", "TB", "PB"] : undefined,
    } as Partial<Plotly.LayoutAxis>;
}

/**
 * Reads all URL parameters and synchronises them to the global state variables
 * and UI elements, without triggering any plot reloads.  Call this on initial
 * load and whenever the browser navigates back/forward.
 */
function syncFromUrl() {
    const params = new URLSearchParams(window.location.search);

    // Log scale
    const logScaleCheckbox = document.getElementById("log_scale") as HTMLInputElement | null;
    if (logScaleCheckbox) {
        USE_LOG_SCALE = params.get("log") === "true";
        logScaleCheckbox.checked = USE_LOG_SCALE;
    }

    // Grid lines
    const gridLinesCheckbox = document.getElementById("grid_lines") as HTMLInputElement | null;
    if (gridLinesCheckbox) {
        SHOW_GRID_LINES = params.get("grid") !== "false";
        gridLinesCheckbox.checked = SHOW_GRID_LINES;
    }

    // Plot titles
    const plotTitlesCheckbox = document.getElementById("plot_titles") as HTMLInputElement | null;
    if (plotTitlesCheckbox) {
        SHOW_PLOT_TITLES = params.get("titles") !== "false";
        plotTitlesCheckbox.checked = SHOW_PLOT_TITLES;
    }

    // Cumulative
    const cumulativeCheckbox = document.getElementById("cumulative") as HTMLInputElement | null;
    if (cumulativeCheckbox) {
        USE_CUMULATIVE = params.get("cumulative") === "true";
        cumulativeCheckbox.checked = USE_CUMULATIVE;
    }

    // Plot type (bar vs line) — independent for over-time and histogram
    USE_OT_LINE_PLOT = params.get("ot_plot_type") === "line";
    const otPlotTypeSelect = document.getElementById("ot_plot_type") as HTMLSelectElement | null;
    if (otPlotTypeSelect) otPlotTypeSelect.value = USE_OT_LINE_PLOT ? "line" : "bar";

    USE_HIST_LINE_PLOT = params.get("hist_plot_type") === "line";
    const histPlotTypeSelect = document.getElementById("hist_plot_type") as HTMLSelectElement | null;
    if (histPlotTypeSelect) histPlotTypeSelect.value = USE_HIST_LINE_PLOT ? "line" : "bar";

    // Stacked vs overlay for grouped over-time plot (default: stacked)
    USE_STACKED = params.get("stacked") !== "false";
    const stackedSelect = document.getElementById("ot_stacked") as HTMLSelectElement | null;
    if (stackedSelect) stackedSelect.value = USE_STACKED ? "stacked" : "overlay";

    // Prefix (binary vs decimal)
    const prefixSelector = document.getElementById("prefix") as HTMLSelectElement | null;
    if (prefixSelector) {
        USE_BINARY = params.get("prefix") === "binary";
        prefixSelector.value = USE_BINARY ? "binary" : "decimal";
    }

    // Geo view
    const urlMap = params.get("map");
    const validGeoViews = ["regions", "points", "table", "aws", "gcp"];
    GEO_VIEW = urlMap !== null && validGeoViews.includes(urlMap) ? urlMap : "regions";
    const urlResolution = params.get("resolution");
    GEO_RESOLUTION = urlResolution === "subdivisions" ? "subdivisions" : "countries";
    const geoResolutionRadio = document.querySelector(`input[name="geo_resolution"][value="${GEO_RESOLUTION}"]`) as HTMLInputElement | null;
    if (geoResolutionRadio) geoResolutionRadio.checked = true;
    const geoRadio = document.querySelector(`input[name="geo_view"][value="${GEO_VIEW}"]`) as HTMLInputElement | null;
    if (geoRadio) geoRadio.checked = true;
    apply_geo_view_mode(GEO_VIEW);

    // Over-time view (plot vs table)
    USE_OVER_TIME_TABLE = params.get("over_time") === "table";
    const overTimeValue = USE_OVER_TIME_TABLE ? "table" : "plot";
    const overTimeRadio = document.querySelector(`input[name="over_time_view"][value="${overTimeValue}"]`) as HTMLInputElement | null;
    if (overTimeRadio) overTimeRadio.checked = true;
    apply_view_mode("over_time_plot", "over_time_table", USE_OVER_TIME_TABLE);
    apply_over_time_group_by_visibility();
    const validAggregations = ["daily", "weekly", "monthly", "yearly"];
    const urlAggregation = params.get("aggregation");
    TIME_AGGREGATION = urlAggregation !== null && validAggregations.includes(urlAggregation) ? urlAggregation : "daily";
    const aggregationRadio = document.querySelector(`input[name="time_aggregation"][value="${TIME_AGGREGATION}"]`) as HTMLInputElement | null;
    if (aggregationRadio) aggregationRadio.checked = true;

    // Over-time group by
    const groupBySelector = document.getElementById("over_time_group_by") as HTMLSelectElement | null;
    if (groupBySelector) {
        const urlGroupBy = params.get("group_by");
        OVER_TIME_GROUP_BY = (urlGroupBy !== null && ["none", "dandisets", "asset_type"].includes(urlGroupBy)) ? urlGroupBy : "none";
        groupBySelector.value = OVER_TIME_GROUP_BY;
    }
    apply_daily_aggregation_restriction();

    // Plotted metric, independent for the over-time and histogram sections
    OVER_TIME_METRIC = validate_plot_metric(params.get("ot_metric"), RAW_PLOT_METRICS);
    apply_over_time_metric_visibility();

    // Top N dandisets
    const topNInput = document.getElementById("top_n_dandisets") as HTMLInputElement | null;
    if (topNInput) {
        const urlTopN = parseInt(params.get("top_n") ?? "", 10);
        TOP_N_DANDISETS = (!isNaN(urlTopN) && urlTopN >= 1) ? urlTopN : 8;
        topNInput.value = String(TOP_N_DANDISETS);
    }

    // Histogram view (plot vs table)
    USE_HISTOGRAM_TABLE = params.get("histogram") === "table";
    const histogramValue = USE_HISTOGRAM_TABLE ? "table" : "plot";
    const histogramRadio = document.querySelector(`input[name="histogram_view"][value="${histogramValue}"]`) as HTMLInputElement | null;
    if (histogramRadio) histogramRadio.checked = true;
    apply_view_mode("histogram_plot", "histogram_table", USE_HISTOGRAM_TABLE);

    // Which metrics are on offer, and which of them is the default, both follow
    // the current selection; apply_histogram_metric_visibility() re-resolves
    // this once the Dandiset list has arrived and a selection is made.
    const histogram_is_archive = histogram_shows_dandisets();
    HISTOGRAM_METRIC = validate_plot_metric(
        params.get("hist_metric"),
        histogram_metrics_for(histogram_is_archive),
        default_histogram_metric(histogram_is_archive)
    );
    apply_histogram_metric_visibility();

    // Ignore testing Dandisets
    const ignoreTestingCheckbox = document.getElementById("ignore_testing_dandisets") as HTMLInputElement | null;
    if (ignoreTestingCheckbox) {
        IGNORE_TESTING_DANDISETS = params.get("ignore_testing") !== "false";
        ignoreTestingCheckbox.checked = IGNORE_TESTING_DANDISETS;
    }
    apply_ignore_testing_visibility();
}

/**
 * Shows the "Ignore testing datasets" setting only where it applies: the
 * per-Dandiset table, which is the archive-wide selection.  Any other selection
 * lists assets rather than Dandisets, so there is nothing to filter.
 */
function apply_ignore_testing_visibility() {
    const container = document.getElementById("hist_ignore_testing_container");
    if (!container) return;
    const selector = document.getElementById("dandiset_selector") as HTMLSelectElement | null;
    const is_archive = !selector || selector.value === "archive";
    container.style.display = is_archive ? "" : "none";
}

/**
 * Wires up open/close behaviour for a settings panel (gear wheel).
 * Clicking the button toggles the panel; clicking outside or pressing Escape
 * closes it.
 */
function setupSettingsPanel(btnId: string, panelId: string): void {
    const btn = document.getElementById(btnId);
    const panel = document.getElementById(panelId);
    if (!btn || !panel) return;

    btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const isOpen = panel.classList.toggle("open");
        btn.setAttribute("aria-expanded", String(isOpen));
        panel.setAttribute("aria-hidden", String(!isOpen));
    });
    document.addEventListener("click", (e) => {
        if (!panel.contains(e.target as Node | null) && !btn.contains(e.target as Node | null)) {
            panel.classList.remove("open");
            btn.setAttribute("aria-expanded", "false");
            panel.setAttribute("aria-hidden", "true");
        }
    });
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
            panel.classList.remove("open");
            btn.setAttribute("aria-expanded", "false");
            panel.setAttribute("aria-hidden", "true");
        }
    });
}

window.addEventListener("load", () => {
    // Theme toggle button
    const themeToggleBtn = document.getElementById("theme_toggle_btn");
    if (themeToggleBtn) {
        themeToggleBtn.addEventListener("click", toggleTheme);
    }

    // Settings panels (gear wheels) open/close
    setupSettingsPanel("settings_btn", "settings_panel");
    setupSettingsPanel("ot_settings_btn", "ot_settings_panel");
    setupSettingsPanel("hist_settings_btn", "hist_settings_panel");

    // Add event listener for log scale checkbox
    const logScaleCheckbox = document.getElementById("log_scale");
    if (logScaleCheckbox) {
        logScaleCheckbox.addEventListener("change", () => {
            USE_LOG_SCALE = (logScaleCheckbox as HTMLInputElement).checked;

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "log", String(USE_LOG_SCALE), "false");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            // Get the current dandiset ID
            const dandiset_selector = document.getElementById("dandiset_selector") as HTMLSelectElement | null;
            const selected_dandiset = dandiset_selector?.value ?? "";

            // Reload plots with the current dandiset ID
            load_over_time_plot(selected_dandiset);
            load_histogram(selected_dandiset);
            load_cloud_histograms(selected_dandiset);
            load_geographic_heatmap(selected_dandiset);
        });
    }

    // Add event listener for the grid lines checkbox
    const gridLinesCheckbox = document.getElementById("grid_lines");
    if (gridLinesCheckbox) {
        gridLinesCheckbox.addEventListener("change", () => {
            SHOW_GRID_LINES = (gridLinesCheckbox as HTMLInputElement).checked;

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "grid", String(SHOW_GRID_LINES), "true");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            const selected_dandiset = (document.getElementById("dandiset_selector") as HTMLSelectElement | null)?.value ?? "";
            load_over_time_plot(selected_dandiset);
            load_histogram(selected_dandiset);
        });
    }

    // Add event listener for plot titles checkbox
    const plotTitlesCheckbox = document.getElementById("plot_titles");
    if (plotTitlesCheckbox) {
        plotTitlesCheckbox.addEventListener("change", () => {
            SHOW_PLOT_TITLES = (plotTitlesCheckbox as HTMLInputElement).checked;

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "titles", String(SHOW_PLOT_TITLES), "true");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            // Only the two plots with titles to hide.
            const dandiset_selector = document.getElementById("dandiset_selector") as HTMLSelectElement | null;
            const selected_dandiset = dandiset_selector?.value ?? "";
            load_over_time_plot(selected_dandiset);
            load_histogram(selected_dandiset);
        });
    }

    // Add event listener for cumulative totals
    const cumulativeCheckbox = document.getElementById("cumulative");
    if (cumulativeCheckbox) {
        cumulativeCheckbox.addEventListener("change", () => {
            USE_CUMULATIVE = (cumulativeCheckbox as HTMLInputElement).checked;

            const params = new URLSearchParams(window.location.search);
            if ((cumulativeCheckbox as HTMLInputElement).checked) {
                params.set("cumulative", "true");
            } else {
                params.delete("cumulative");
            }
            const query = params.toString();
            const newUrl = window.location.pathname + (query ? "?" + query : "");
            window.history.pushState({}, "", newUrl);

            // Get the current dandiset ID
            const dandiset_selector = document.getElementById("dandiset_selector") as HTMLSelectElement | null;
            const selected_dandiset = dandiset_selector?.value ?? "";

            // Reload plots with the current dandiset ID
            load_over_time_plot(selected_dandiset);
            load_histogram(selected_dandiset);
            load_cloud_histograms(selected_dandiset);
            load_geographic_heatmap(selected_dandiset);
        });
    }

    // Add event listener for over-time plot type toggle (bar vs line)
    const otPlotTypeSelect = document.getElementById("ot_plot_type");
    if (otPlotTypeSelect) {
        otPlotTypeSelect.addEventListener("change", () => {
            USE_OT_LINE_PLOT = (otPlotTypeSelect as HTMLSelectElement).value === "line";

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "ot_plot_type", (otPlotTypeSelect as HTMLSelectElement).value, "bar");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            const selected_dandiset = (document.getElementById("dandiset_selector") as HTMLSelectElement | null)?.value ?? "";
            load_over_time_plot(selected_dandiset);
        });
    }

    // Add event listener for stacked vs overlay toggle
    const stackedSelect = document.getElementById("ot_stacked");
    if (stackedSelect) {
        stackedSelect.addEventListener("change", () => {
            USE_STACKED = (stackedSelect as HTMLSelectElement).value === "stacked";

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "stacked", String(USE_STACKED), "true");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            const selected_dandiset = (document.getElementById("dandiset_selector") as HTMLSelectElement | null)?.value ?? "";
            load_over_time_plot(selected_dandiset);
        });
    }

    // Add event listener for histogram plot type toggle (bar vs line)
    const histPlotTypeSelect = document.getElementById("hist_plot_type");
    if (histPlotTypeSelect) {
        histPlotTypeSelect.addEventListener("change", () => {
            USE_HIST_LINE_PLOT = (histPlotTypeSelect as HTMLSelectElement).value === "line";

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "hist_plot_type", (histPlotTypeSelect as HTMLSelectElement).value, "bar");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            const selected_dandiset = (document.getElementById("dandiset_selector") as HTMLSelectElement | null)?.value ?? "";
            load_histogram(selected_dandiset);
        });
    }

    // Add event listener for binary/decimal toggle
    const prefix_selector = document.getElementById("prefix");
    if (prefix_selector) {
        prefix_selector.addEventListener("change", () => {
            USE_BINARY = (prefix_selector as HTMLSelectElement).value === "binary";

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "prefix", (prefix_selector as HTMLSelectElement).value, "decimal");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            // Get the current dandiset ID
            const dandiset_selector = document.getElementById("dandiset_selector") as HTMLSelectElement | null;
            const selected_dandiset = dandiset_selector?.value ?? "";

            // Reload plots with the current dandiset ID
            update_totals(selected_dandiset);
            load_over_time_plot(selected_dandiset);
            load_histogram(selected_dandiset);
            load_cloud_histograms(selected_dandiset);
            load_geographic_heatmap(selected_dandiset);
        });
    }

    // Add event listener for over-time view radio toggle (Plot vs Table)
    const overTimeViewRadios = document.querySelectorAll('input[name="over_time_view"]');
    overTimeViewRadios.forEach((radio) => {
        radio.addEventListener("change", () => {
            USE_OVER_TIME_TABLE = (radio as HTMLInputElement).value === "table";

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "over_time", (radio as HTMLInputElement).value, "plot");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            apply_view_mode("over_time_plot", "over_time_table", USE_OVER_TIME_TABLE);
            resize_plot("over_time_plot");
            apply_over_time_group_by_visibility();
            apply_over_time_metric_visibility();
        });
    });

    // Add event listener for the over-time metric selector
    const otMetricSelect = document.getElementById("over_time_metric");
    if (otMetricSelect) {
        otMetricSelect.addEventListener("change", () => {
            OVER_TIME_METRIC = (otMetricSelect as HTMLSelectElement).value;

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "ot_metric", OVER_TIME_METRIC, "bytes");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            const selected_dandiset = (document.getElementById("dandiset_selector") as HTMLSelectElement | null)?.value ?? "";
            load_over_time_plot(selected_dandiset);
        });
    }

    // Add event listener for histogram view radio toggle (Plot vs Table)
    const histogramViewRadios = document.querySelectorAll('input[name="histogram_view"]');
    histogramViewRadios.forEach((radio) => {
        radio.addEventListener("change", () => {
            USE_HISTOGRAM_TABLE = (radio as HTMLInputElement).value === "table";

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "histogram", (radio as HTMLInputElement).value, "plot");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            apply_view_mode("histogram_plot", "histogram_table", USE_HISTOGRAM_TABLE);
            resize_plot("histogram_plot");
            apply_histogram_metric_visibility();
        });
    });

    // Add event listener for the histogram metric selector
    const histMetricSelect = document.getElementById("histogram_metric");
    if (histMetricSelect) {
        histMetricSelect.addEventListener("change", () => {
            HISTOGRAM_METRIC = (histMetricSelect as HTMLSelectElement).value;

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "hist_metric", HISTOGRAM_METRIC, default_histogram_metric(histogram_shows_dandisets()));
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            const selected_dandiset = (document.getElementById("dandiset_selector") as HTMLSelectElement | null)?.value ?? "";
            load_histogram(selected_dandiset);
        });
    }

    // Add event listener for the "Ignore testing datasets" checkbox
    const ignoreTestingCheckbox = document.getElementById("ignore_testing_dandisets");
    if (ignoreTestingCheckbox) {
        ignoreTestingCheckbox.addEventListener("change", () => {
            IGNORE_TESTING_DANDISETS = (ignoreTestingCheckbox as HTMLInputElement).checked;

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "ignore_testing", String(IGNORE_TESTING_DANDISETS), "true");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            const selected_dandiset = (document.getElementById("dandiset_selector") as HTMLSelectElement | null)?.value ?? "";
            load_histogram(selected_dandiset);
        });
    }

    // Add event listener for time aggregation radio toggle (Daily / Weekly / Monthly / Yearly)
    const timeAggregationRadios = document.querySelectorAll('input[name="time_aggregation"]');
    timeAggregationRadios.forEach((radio) => {
        radio.addEventListener("change", () => {
            TIME_AGGREGATION = (radio as HTMLInputElement).value;

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "aggregation", TIME_AGGREGATION, "daily");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            const selected_dandiset = (document.getElementById("dandiset_selector") as HTMLSelectElement | null)?.value ?? "";
            load_over_time_plot(selected_dandiset);
        });
    });

    // Add event listener for the single geo view toggle (Regions / Points / Table / AWS / GCP)
    const geoViewRadios = document.querySelectorAll('input[name="geo_view"]');
    geoViewRadios.forEach((radio) => {
        radio.addEventListener("change", () => {
            GEO_VIEW = (radio as HTMLInputElement).value;

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "map", GEO_VIEW, "regions");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            apply_geo_view_mode(GEO_VIEW);

            const selected_dandiset = (document.getElementById("dandiset_selector") as HTMLSelectElement | null)?.value ?? "";
            // Re-render the map only when a map mode is selected
            if (GEO_VIEW === "regions" || GEO_VIEW === "points") {
                load_geographic_heatmap(selected_dandiset);
            }
        });
    });

    // Add event listener for the map's detail toggle (Countries / Subdivisions)
    document.querySelectorAll('input[name="geo_resolution"]').forEach((radio) => {
        radio.addEventListener("change", () => {
            GEO_RESOLUTION = (radio as HTMLInputElement).value;

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "resolution", GEO_RESOLUTION, "countries");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            const selected_dandiset = (document.getElementById("dandiset_selector") as HTMLSelectElement | null)?.value ?? "";
            if (GEO_VIEW === "regions") load_geographic_heatmap(selected_dandiset);
        });
    });

    // Add event listener for over-time group-by selector
    const groupBySelector = document.getElementById("over_time_group_by");
    if (groupBySelector) {
        groupBySelector.addEventListener("change", () => {
            OVER_TIME_GROUP_BY = (groupBySelector as HTMLSelectElement).value;
            apply_daily_aggregation_restriction();
            apply_over_time_metric_visibility();

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "group_by", OVER_TIME_GROUP_BY, "none");
            setUrlParam(params, "aggregation", TIME_AGGREGATION, "daily");
            setUrlParam(params, "ot_metric", OVER_TIME_METRIC, "bytes");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            const selected_dandiset = (document.getElementById("dandiset_selector") as HTMLSelectElement | null)?.value ?? "";
            load_over_time_plot(selected_dandiset);
        });
    }

    // Add event listener for top-N dandisets setting
    const topNInput = document.getElementById("top_n_dandisets");
    if (topNInput) {
        topNInput.addEventListener("change", () => {
            const val = parseInt((topNInput as HTMLInputElement).value, 10);
            TOP_N_DANDISETS = (!isNaN(val) && val >= 1) ? val : 8;
            (topNInput as HTMLInputElement).value = String(TOP_N_DANDISETS);

            const params = new URLSearchParams(window.location.search);
            setUrlParam(params, "top_n", String(TOP_N_DANDISETS), "8");
            const query = params.toString();
            window.history.pushState({}, "", window.location.pathname + (query ? "?" + query : ""));

            if (OVER_TIME_GROUP_BY === "dandisets") {
                const selected_dandiset = (document.getElementById("dandiset_selector") as HTMLSelectElement | null)?.value ?? "";
                load_over_time_plot(selected_dandiset);
            }
        });
    }
});

// Add an event listener for window resize
window.addEventListener("resize", resizePlots);

/**
 * Re-sizes a rendered Plotly graph to its container, doing nothing when the
 * graph is absent, empty, or hidden — Plotly throws on a hidden div, which has
 * no width to size to.  Used both on window resize and when a plot is shown
 * again, since one drawn while hidden falls back to Plotly's default size.
 */
function resize_plot(plot_id: string): void {
    const el = document.getElementById(plot_id) as Plotly.PlotlyHTMLElement | null;
    if (el && (el as any).data && el.offsetParent !== null) {
        Plotly.Plots.resize(el);
    }
}

function resizePlots() {
    const plotIds = ["over_time_plot", "histogram_plot", "aws_histogram", "geography_heatmap"];
    plotIds.forEach(resize_plot);

    // Update min zoom for the choroplethmap based on new width
    const mapEl = document.getElementById("geography_heatmap") as Plotly.PlotlyHTMLElement | null;
    if (mapEl && GEO_VIEW === "regions" && (mapEl as any)._fullLayout && (mapEl as any)._fullLayout.map && (mapEl as any)._fullLayout.map._subplot) {
        const minZoom = default_choropleth_view(mapEl.offsetWidth).min_zoom;
        const map = (mapEl as any)._fullLayout.map._subplot.map;
        if (map && map.setMinZoom) {
            map.setMinZoom(minZoom);
        }
    }
}



// Only the points map plots these, and it waits on this rather than racing it:
// a map drawn before the coordinates arrive would drop every marker it has.
const REGION_COORDINATES_PROMISE: Promise<void> = fetchWithRetry(REGION_CODES_TO_LATITUDE_LONGITUDE_URL)
    .then((response) => response.text())
    .then((data) => {
        // An empty document parses to nothing at all; the lookup stays an object
        // either way, so that reading a region from it is always safe.
        REGION_CODES_TO_LATITUDE_LONGITUDE =
            (loadYaml(data) as Record<string, { latitude: number; longitude: number }> | null | undefined) ?? {};
    })
    .catch((error) => {
        console.error("Error loading YAML file:", error);
    });

// Both archive totals and dandiset totals are fetched in parallel, but the dropdown
// and initial plots are only rendered once BOTH have resolved. This prevents a race
// condition where update_totals("archive") is called before ALL_DANDISET_TOTALS["archive"]
// has been populated.
const archiveTotalsPromise = fetchWithRetry(ARCHIVE_TOTALS_URL)
    .then((response) => response.text())
    .then((archive_totals_text) => {
        ALL_DANDISET_TOTALS["archive"] = JSON.parse(archive_totals_text);
    })
    .catch((error) => {
        console.error("Error:", error);

        const totals_element = document.getElementById("totals");
        if (totals_element) {
            totals_element.innerText = "Failed to load data for archive totals.";
        }
    });

const allDandisetTotalsPromise = fetchWithRetry(ALL_DANDISET_TOTALS_URL)
    .then((response) => response.text())
    .then((all_dandiset_totals_text) => {
        Object.assign(ALL_DANDISET_TOTALS, JSON.parse(all_dandiset_totals_text));
    })
    .catch((error) => {
        console.error("Error:", error);
        throw error; // Propagate so Promise.all rejects and its .catch() renders the error message
    });

// Dandiset titles are cosmetic (ID displays fall back to the bare ID when
// missing), so a failure here is logged but does not block the rest of the page.
const dandisetTitlesPromise = fetch_maybe_gzipped_text(DANDISET_ID_TO_TITLE_URL)
    .then((dandiset_titles_text) => {
        Object.assign(DANDISET_TITLES, parse_dandiset_titles_jsonl(dandiset_titles_text));
    })
    .catch((error) => {
        console.error("Error loading dandiset titles:", error);
    });

// Asset counts and stored sizes are only the denominators of the scaled metrics
// in the per-Dandiset table, which fall back to "--" when unavailable, so a
// failure here is logged but does not block the rest of the page.
const dandisetAssetCountsPromise = fetch_maybe_gzipped_text(DANDISET_ID_TO_NUMBER_OF_ASSETS_URL)
    .then((asset_counts_text) => {
        Object.assign(DANDISET_ASSET_COUNTS, parse_dandiset_numbers_jsonl(asset_counts_text));
    })
    .catch((error) => {
        console.error("Error loading dandiset asset counts:", error);
    });

const dandisetTotalSizesPromise = fetch_maybe_gzipped_text(DANDISET_ID_TO_TOTAL_SIZE_URL)
    .then((total_sizes_text) => {
        Object.assign(DANDISET_TOTAL_SIZES, parse_dandiset_numbers_jsonl(total_sizes_text));
    })
    .catch((error) => {
        console.error("Error loading dandiset total sizes:", error);
    });

// Populate the dropdown with IDs and render initial plots only after both fetches complete
Promise.all([
    archiveTotalsPromise,
    allDandisetTotalsPromise,
    dandisetTitlesPromise,
    dandisetAssetCountsPromise,
    dandisetTotalSizesPromise,
])
    .then(() => {
        // Re-sync from URL here as a safety net: if DOMContentLoaded fired
        // before the data was ready, the global state is already correct, but
        // if (in edge cases such as Service Worker caching) the fetch resolved
        // before DOMContentLoaded, this call ensures the URL-driven settings
        // are applied before any plot is rendered for the first time.
        syncFromUrl();

        let dandiset_ids = Object.keys(ALL_DANDISET_TOTALS);
        dandiset_ids.sort((a, b) => {
            if (a === "archive") return -1;
            if (b === "archive") return 1;
            // Compare as numbers if both are numeric
            const aNum = Number(a);
            const bNum = Number(b);
            if (!isNaN(aNum) && !isNaN(bNum)) {
                return aNum - bNum;
            }
            // Fallback to string comparison
            return a.localeCompare(b);
        });

        const selector = document.getElementById("dandiset_selector") as HTMLSelectElement | null;

        if (!selector) {
            throw new Error("Dropdown element not found on main page.");
        }

        dandiset_ids.forEach((id) => {
            const option = document.createElement("option");
            option.value = id;
            option.textContent = format_dandiset_label(id, DANDISET_TITLES);
            selector.appendChild(option);
        });

        // Normalize a raw dandiset ID to a valid selection, falling back to "archive"
        const validateDandisetId = (raw: string | null) => (raw && dandiset_ids.includes(raw) ? raw : "archive");

        // Update the selector and reload all plots/totals for the given dandiset ID
        const setSelectedDandiset = (rawId: string | null) => {
            const id = validateDandisetId(rawId);
            selector.value = id;
            apply_over_time_group_by_visibility();
            apply_over_time_metric_visibility();
            apply_ignore_testing_visibility();
            apply_histogram_metric_visibility();
            update_dandiset_data_link(id);
            update_totals(id);
            return [
                load_over_time_plot(id),
                load_histogram(id),
                load_cloud_histograms(id),
                load_geographic_heatmap(id),
            ];
        };

        // Check URL for a dandiset parameter and load initial plots
        const urlParams = new URLSearchParams(window.location.search);
        const initialHash = window.location.hash;
        const initialPromises = setSelectedDandiset(urlParams.get("dandiset"));

        // Once all initial plots have rendered, re-scroll to the URL hash anchor so
        // that async data loading (which expands the page) doesn't leave the user at
        // the wrong scroll position.  Use allSettled so the scroll still happens even
        // if one or more plots fail to load.
        if (initialHash) {
            Promise.allSettled(initialPromises.map(p => (p instanceof Promise ? p : Promise.resolve()))).then(() => {
                const target = document.querySelector(initialHash);
                if (target) target.scrollIntoView({ behavior: "instant" });
            });
        }

        // Update the plots and URL when a new Dandiset ID is selected
        selector.addEventListener("change", (event) => {
            const id = (event.target as HTMLSelectElement).value;
            // Applied before the URL is written, since the selection decides
            // which metrics the histogram offers and which of them is its
            // default — both of which the "hist_metric" parameter is relative to.
            setSelectedDandiset(id);

            const params = new URLSearchParams(window.location.search);
            if (id === "archive") {
                params.delete("dandiset");
            } else {
                params.set("dandiset", id);
            }
            setUrlParam(params, "hist_metric", HISTOGRAM_METRIC, default_histogram_metric(id === "archive"));
            const query = params.toString();
            const newUrl = window.location.pathname + (query ? "?" + query : "");
            window.history.pushState({}, "", newUrl);
        });

        // Handle browser back/forward navigation
        window.addEventListener("popstate", () => {
            const params = new URLSearchParams(window.location.search);
            syncFromUrl();
            setSelectedDandiset(params.get("dandiset"));
        });
    })
    .catch((error) => {
        console.error("Error:", error);

        // Only overlay error message over first plot element
        const over_time_plot_element = document.getElementById("over_time_plot");
        if (over_time_plot_element) {
            over_time_plot_element.innerText = "Failed to load Dandiset IDs and populate default plots.";
        }
    });

// Points the source-data link beside the Dandiset selector at the GitHub
// folder containing all summary tables for the current selection.
function update_dandiset_data_link(dandiset_id: string) {
    const link = document.getElementById("dandiset_data_link") as HTMLAnchorElement | null;
    if (!link) return;
    const { folder } = derive_data_source_urls(`${BASE_TSV_URL}/${dandiset_id}/by_day.tsv`);
    if (folder) link.href = folder;
    const selection = dandiset_id === "archive" ? "the entire archive" : dandiset_id;
    const label = `Source data tables for ${selection} on GitHub`;
    link.title = label;
    link.setAttribute("aria-label", label);
}

// Function to display scalar totals
function update_totals(dandiset_id: string) {
    const totals_element_id = "totals";
    const totals_element = document.getElementById(totals_element_id);
    const totals = ALL_DANDISET_TOTALS[dandiset_id];  // Include 'archive' as a special key

    try {
        const format_metric = (value: number | string | undefined) =>
            typeof value === "number" ? value.toLocaleString() : String(value ?? "--");
        render_totals_summary(totals_element_id, {
            // Ordered as the table views are: views, then downloads.
            // Tooltips break their own lines (see .info-icon-wide), so each is
            // written as the lines it should read as, at a clause boundary and
            // short enough not to be wrapped again on a phone.
            metrics: [
                { label: "Transferred", value: format_bytes(totals.total_bytes_sent) },
                {
                    label: "Views",
                    value: format_metric(totals.total_number_of_views),
                    tooltip: "Streaming sessions per asset,\ncounted separately from full downloads",
                },
                { label: "Full downloads", value: format_metric(totals.total_number_of_downloads) },
                {
                    label: "Unique visitors",
                    value: format_metric(totals.number_of_requesters),
                    tooltip: "Counted by unique IP address,\nand so may be skewed by\nundetermined VPN usage patterns",
                },
                { label: "Regions", value: format_metric(totals.number_of_unique_regions) },
                { label: "Countries", value: format_metric(totals.number_of_unique_countries) },
            ],
            note: dandiset_id === "undetermined"
                ? "This usage could not be uniquely associated with a particular Dandiset."
                : undefined,
            note_tooltip: dandiset_id === "undetermined"
                ? "The primary cause of this is when an asset is\nremoved from a 'draft' state prior to being\nmade persistent by publication"
                : undefined,
        });
    } catch (error) {
        console.error("Error:", error);
        if (totals_element) {
            totals_element.innerText = "Failed to load totals.";
        }
    }
}

// Abbreviated descriptions shown as tooltip text on legend items when the
// over-time plot is grouped by asset type.
const ASSET_TYPE_DESCRIPTIONS: Record<string, string> = {
    Neurophysiology: "NWB files",
    Microscopy:      "OME-Zarr, TIFF",
    Neuroimaging:    "NIfTI, BVEC, BVAL, TRK",
    Video:          "AVI, MKV, MP4, MOV, WMV",
    Miscellaneous:      "TXT, TSV, JSON, code, etc.",
};

// Categorical colour palette for the "group by Dandisets" overlay bars.
// Colours include 0.7 alpha so overlapping bars remain visible.
const DANDISET_BAR_COLORS = [
    "rgba(88,174,192,0.7)",
    "rgba(255,152,0,0.7)",
    "rgba(76,175,80,0.7)",
    "rgba(229,57,53,0.7)",
    "rgba(156,39,176,0.7)",
    "rgba(233,30,99,0.7)",
    "rgba(0,188,212,0.7)",
    "rgba(205,220,57,0.7)",
    "rgba(255,87,34,0.7)",
    "rgba(63,81,181,0.7)",
    "rgba(0,150,136,0.7)",
    "rgba(255,193,7,0.7)",
    "rgba(96,125,139,0.7)",
    "rgba(33,150,243,0.7)",
    "rgba(139,195,74,0.7)",
    "rgba(171,71,188,0.7)",
    "rgba(121,85,72,0.7)",
    "rgba(0,230,118,0.7)",
    "rgba(244,67,54,0.7)",
    "rgba(3,169,244,0.7)",
];

/**
 * Adds SVG <title> tooltip elements to Plotly legend items whose display name
 * appears in `label_to_tooltip`.  Attaches to the plotly_afterplot event so
 * tooltips survive redraws (theme switches, resizes, trace toggles, etc.).
 *
 * @param plot_element_id - ID of the Plotly graph div.
 * @param label_to_tooltip - Map of legend label → tooltip string.
 */
function attach_legend_tooltips(plot_element_id: string, label_to_tooltip: Record<string, string>): void {
    const el = document.getElementById(plot_element_id);
    if (!el) return;

    function inject_titles() {
        el!.querySelectorAll(".legendtext").forEach((text_el) => {
            const desc = label_to_tooltip[text_el.textContent!];
            if (!desc) return;
            const group = text_el.closest(".traces");
            if (!group) return;
            // Replace any stale title so re-renders always have the correct text.
            const existing = group.querySelector("title");
            if (existing) existing.remove();
            const title_el = document.createElementNS("http://www.w3.org/2000/svg", "title");
            title_el.textContent = desc;
            group.appendChild(title_el);
        });
    }

    inject_titles();
    // `el.on()` is Plotly's own event-emitter API (added to the graph div by
    // Plotly.newPlot); it is the documented way to subscribe to plotly_* events.
    (el as Plotly.PlotlyHTMLElement).on("plotly_afterplot", inject_titles);
}

/**
 * Returns the largest value the y-axis has to accommodate, which sets the unit
 * the plot is effectively drawn in: the per-x stacked total when traces are
 * stacked on top of one another, otherwise the largest single trace value.
 */
function peak_plotted_value(traces: Array<{ x: unknown; y: unknown }>, stacked: boolean): number {
    const series = traces.map((t) => ({ x: t.x as string[], y: t.y as number[] }));
    if (series.length === 0) return 0;
    if (!stacked) {
        return series.reduce((max, s) => s.y.reduce((m, v) => (v > m ? v : m), max), 0);
    }
    const totals = new Map<string, number>();
    series.forEach((s) => s.x.forEach((x, i) => totals.set(x, (totals.get(x) ?? 0) + (s.y[i] || 0))));
    return Array.from(totals.values()).reduce((m, v) => (v > m ? v : m), 0);
}

/**
 * Builds the over-time plot's title, naming the unit the y-axis is effectively
 * in (e.g. "TB per day", or "Views per day" when views are plotted) rather than
 * the generic "Usage".  `peak_value` is the largest plotted value, which
 * determines that unit for the byte metric.
 */
function build_over_time_title(aggregation: string, peak_value: number): string {
    const bin_suffixes: Record<string, string> = {
        daily:   "per day",
        weekly:  "per week",
        monthly: "per month",
        yearly:  "per year",
    };
    return `${metric_unit_label(OVER_TIME_METRIC, peak_value, USE_BINARY)} ${bin_suffixes[aggregation]}`;
}

const OVER_TIME_YAXIS_TITLES: Record<string, string> = {
    bytes:     "Data transferred",
    views:     "Streaming views",
    downloads: "Download counts",
};

const OVER_TIME_XAXIS_TITLES: Record<string, string> = {
    monthly: "Month",
    yearly:  "Year",
};

/**
 * Builds the shared layout options used by both single-series and grouped
 * over-time plots.  `peak_value` is the largest plotted value; it names the
 * unit in the title (see build_over_time_title).
 */
function build_over_time_layout(dates: string[], peak_value: number): Partial<Plotly.Layout> {
    const tick_formats: Record<string, string> = {
        daily:   "%Y-%m-%d",
        weekly:  "%Y-%m-%d",
        monthly: "%Y-%m",
        yearly:  "%Y",
    };

    const layout = applyTheme({
        bargap: 0,
        title: {
            text: USE_CUMULATIVE
                ? `Total ${OVER_TIME_METRIC === "bytes" ? "data transferred" : (METRIC_LABELS[OVER_TIME_METRIC] ?? OVER_TIME_METRIC).toLowerCase()} to date`
                : build_over_time_title(TIME_AGGREGATION, peak_value),
            font: { size: 24 }
        },
        xaxis: {
            automargin: true,
            title: { text: OVER_TIME_XAXIS_TITLES[TIME_AGGREGATION] ?? "Date", standoff: 12 },
            tickformat: tick_formats[TIME_AGGREGATION],
        },
        yaxis: {
            ...build_metric_yaxis(OVER_TIME_METRIC, "s"),
            automargin: true,
            title: {
                // A log axis is easy to misread as a linear one, its ticks
                // aside, so the title says so.
                text:
                    (OVER_TIME_YAXIS_TITLES[OVER_TIME_METRIC] ?? METRIC_LABELS[OVER_TIME_METRIC] ?? OVER_TIME_METRIC) +
                    (USE_LOG_SCALE ? " (log scale)" : ""),
                standoff: 12,
            },
        },
    });

    // For cumulative views, remove range gaps so the display is continuous
    if (USE_CUMULATIVE && dates.length > 0) {
        if (TIME_AGGREGATION === "daily") {
            const date_set = new Set(dates);
            const date_objects = dates.map(d => new Date(d + "T00:00:00Z"));
            const min_date = new Date(Math.min(...date_objects.map(d => d.getTime())));
            const max_date = new Date(Math.max(...date_objects.map(d => d.getTime())));
            const all_dates: string[] = [];
            for (let d = new Date(min_date); d <= max_date; d.setDate(d.getDate() + 1)) {
                all_dates.push(d.toISOString().slice(0, 10));
            }
            if (layout.xaxis) (layout.xaxis as any).rangebreaks = [{ values: all_dates.filter(d => !date_set.has(d)) }];
        } else if (TIME_AGGREGATION === "weekly") {
            // dates are "YYYY-MM-DD" (Mondays); keep only those, remove all other days
            const week_set = new Set(dates);
            const date_objects = dates.map(d => new Date(d + "T00:00:00Z"));
            const min_date = new Date(Math.min(...date_objects.map(d => d.getTime())));
            const max_date = new Date(Math.max(...date_objects.map(d => d.getTime())));
            // Extend to end of last week (Sunday)
            const end_date = new Date(max_date);
            end_date.setUTCDate(end_date.getUTCDate() + 6);
            const all_days: string[] = [];
            for (let d = new Date(min_date); d <= end_date; d.setUTCDate(d.getUTCDate() + 1)) {
                all_days.push(d.toISOString().slice(0, 10));
            }
            if (layout.xaxis) (layout.xaxis as any).rangebreaks = [{ values: all_days.filter(d => !week_set.has(d)) }];
        } else if (TIME_AGGREGATION === "monthly") {
            // dates are "YYYY-MM" (month bin keys); map to "YYYY-MM-01" for Date operations
            const month_starts = new Set(dates.map(d => d + "-01"));
            const date_objects = dates.map(d => new Date(d + "-01T00:00:00Z"));
            const min_date = new Date(Math.min(...date_objects.map(d => d.getTime())));
            const max_date = new Date(Math.max(...date_objects.map(d => d.getTime())));
            // Extend to last day of the final month
            const end_date = new Date(max_date);
            end_date.setUTCMonth(end_date.getUTCMonth() + 1);
            end_date.setUTCDate(0);
            const all_days: string[] = [];
            for (let d = new Date(min_date); d <= end_date; d.setUTCDate(d.getUTCDate() + 1)) {
                all_days.push(d.toISOString().slice(0, 10));
            }
            if (layout.xaxis) (layout.xaxis as any).rangebreaks = [{ values: all_days.filter(d => !month_starts.has(d)) }];
        }
    }

    return layout;
}

// Function to fetch and render the over time for a given Dandiset ID
function load_over_time_plot(dandiset_id: string): Promise<void> {
    const plot_element_id = "over_time_plot";

    // Clear any locked height from the previous dandiset to avoid a stale gap
    const over_time_el = document.getElementById(plot_element_id);
    const section_el = (over_time_el && over_time_el.closest('.view-section')) as HTMLElement | null;
    if (section_el) section_el.style.minHeight = "";

    // ── Grouped mode: overlay asset types ────────────────────────────────────
    if (OVER_TIME_GROUP_BY === "asset_type") {
        const tsv_url = `${BASE_TSV_URL}/${dandiset_id}/by_asset_type_per_week.tsv`;
        const archive_tsv_url = `${BASE_TSV_URL}/${dandiset_id}/by_day.tsv`;

        const asset_type_promise = fetch(tsv_url)
            .then((r) => {
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                return r.text();
            });
        const archive_promise = fetch(archive_tsv_url)
            .then((r) => r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`)))
            .then((text) => parse_by_day_tsv(text))
            .catch(() => null);

        return Promise.all([asset_type_promise, archive_promise])
            .then(([text, archive_data]) => {
                const { dates: raw_dates, asset_types, series_map } = parse_by_asset_type_per_week_tsv(text);

                // Data is weekly; treat "daily" aggregation as weekly since no finer data exists
                const effective_aggregation = TIME_AGGREGATION === "daily" ? "weekly" : TIME_AGGREGATION;

                const bin_label_prefix: Record<string, string> = {
                    weekly: "Week of ", monthly: "Month: ", yearly: "Year: ",
                };

                const all_dates_for_layout: string[] = [];

                const plot_info = asset_types.map((type, i) => {
                    const raw_bytes = series_map.get(type) ?? [];
                    const agg = aggregate_by_timebin(raw_dates, raw_bytes, effective_aggregation);
                    const plot_data = USE_CUMULATIVE ? make_cumulative(agg.bytes_sent) : agg.bytes_sent;
                    const human_readable = plot_data.map((b) => format_bytes(b));
                    const color = DANDISET_BAR_COLORS[i % DANDISET_BAR_COLORS.length];
                    all_dates_for_layout.push(...agg.dates);
                    return {
                        ...(USE_OT_LINE_PLOT
                            ? {
                                type: "scatter", mode: "lines", line: { color },
                                ...(USE_STACKED
                                    ? { stackgroup: "one" }
                                    : { fill: "tozeroy", fillcolor: color_with_alpha(color, 0.2) }),
                            }
                            : { type: "bar", marker: { color } }),
                        name: type,
                        x: agg.dates,
                        y: plot_data,
                        text: agg.dates.map((date, idx) =>
                            `${type}<br>${bin_label_prefix[effective_aggregation]}${date}<br>${human_readable[idx]}`
                        ),
                        textposition: "none",
                        hoverinfo: "text",
                    };
                });

                // Bytes per week that the asset-type breakdown accounts for
                const total_bytes = raw_dates.map((_, i) =>
                    asset_types.reduce((sum, type) => sum + ((series_map.get(type) ?? [])[i] || 0), 0)
                );

                // Build an "Other" series: archive total minus the sum of all asset types
                if (archive_data) {
                    const undetermined_weekly = undetermined_bytes_per_week(
                        raw_dates, total_bytes, archive_data.dates, archive_data.bytes,
                    );
                    // Skip the series outright when every byte is accounted for, rather
                    // than leaving an always-empty entry in the legend
                    if (undetermined_weekly.some((bytes) => bytes > 0)) {
                        const agg_other = aggregate_by_timebin(raw_dates, undetermined_weekly, effective_aggregation);
                        const other_y = USE_CUMULATIVE ? make_cumulative(agg_other.bytes_sent) : agg_other.bytes_sent;
                        const other_human_readable = other_y.map((b) => format_bytes(b));
                        plot_info.push({
                            ...(USE_OT_LINE_PLOT
                                ? {
                                    type: "scatter", mode: "lines", line: { color: "rgba(150,150,150,0.7)" },
                                    ...(USE_STACKED
                                        ? { stackgroup: "one" }
                                        : { fill: "tozeroy", fillcolor: "rgba(150,150,150,0.15)" }),
                                }
                                : { type: "bar", marker: { color: "rgba(150,150,150,0.7)" } }),
                            name: "Undetermined file types",
                            x: agg_other.dates,
                            y: other_y,
                            text: agg_other.dates.map((date, idx) =>
                                `Undetermined file types<br>${bin_label_prefix[effective_aggregation]}${date}<br>${other_human_readable[idx]}`
                            ),
                            textposition: "none",
                            hoverinfo: "text",
                        });
                        all_dates_for_layout.push(...agg_other.dates);
                    }
                }

                const unique_dates = [...new Set(all_dates_for_layout)].sort();
                const peak_bytes = peak_plotted_value(plot_info, USE_STACKED);
                const layout = build_over_time_layout(unique_dates, peak_bytes);
                if (!USE_OT_LINE_PLOT) layout.barmode = USE_STACKED ? "stack" : "overlay";
                layout.showlegend = true;
                layout.legend = { title: { text: "Asset type" } };

                // Override title for "daily" since we show weekly granularity
                if (!USE_OT_LINE_PLOT && TIME_AGGREGATION === "daily") {
                    if (layout.title && typeof layout.title === 'object') {
                        (layout.title as Partial<Plotly.DataTitle>).text = build_over_time_title("weekly", peak_bytes);
                    }
                }

                Plotly.newPlot(plot_element_id, plot_info as Plotly.Data[], layout, PLOTLY_CONFIG);
                set_plot_source_url(plot_element_id, tsv_url);
                attach_legend_tooltips(plot_element_id, ASSET_TYPE_DESCRIPTIONS);

                // Table: show total bytes per time bin (sum across all asset types)
                const agg_total = aggregate_by_timebin(raw_dates, total_bytes, effective_aggregation);
                const per_bin_titles: Record<string, string> = {
                    weekly: "Usage per week",
                    monthly: "Usage per month", yearly: "Usage per year",
                };
                const date_col_labels: Record<string, string> = {
                    weekly: "Week of", monthly: "Month", yearly: "Year",
                };
                const count_format = (n: number) => n.toLocaleString();
                if (archive_data) {
                    const agg_req = aggregate_by_timebin(archive_data.dates, archive_data.requests, effective_aggregation);
                    const agg_dl = aggregate_by_timebin(archive_data.dates, archive_data.downloads, effective_aggregation);
                    const agg_views = aggregate_by_timebin(archive_data.dates, archive_data.views, effective_aggregation);
                    const req_by_date = new Map(agg_req.dates.map((d, i) => [d, agg_req.bytes_sent[i]]));
                    const dl_by_date = new Map(agg_dl.dates.map((d, i) => [d, agg_dl.bytes_sent[i]]));
                    const views_by_date = new Map(agg_views.dates.map((d, i) => [d, agg_views.bytes_sent[i]]));
                    const combined = agg_total.dates.map((date, i) => ({
                        date,
                        bytes: agg_total.bytes_sent[i],
                        requests: req_by_date.get(date) ?? 0,
                        downloads: dl_by_date.get(date) ?? 0,
                        views: views_by_date.get(date) ?? 0,
                    }));
                    render_sortable_table("over_time_table", per_bin_titles[effective_aggregation], [
                        { label: date_col_labels[effective_aggregation], key: "date", numeric: false },
                        { label: "Bytes", key: "bytes", numeric: true },
                        { label: "Views", key: "views", numeric: true, format_fn: count_format },
                        { label: "Downloads", key: "downloads", numeric: true, format_fn: count_format },
                        { label: "Requests", key: "requests", numeric: true, format_fn: count_format },
                    ], combined, format_bytes, tsv_url);
                } else {
                    const combined = agg_total.dates.map((date, i) => ({ date, bytes: agg_total.bytes_sent[i] }));
                    render_sortable_table("over_time_table", per_bin_titles[effective_aggregation], [
                        { label: date_col_labels[effective_aggregation], key: "date", numeric: false },
                        { label: "Bytes", key: "bytes", numeric: true },
                    ], combined, format_bytes, tsv_url);
                }

                apply_view_mode(plot_element_id, "over_time_table", USE_OVER_TIME_TABLE);
            })
            .catch((error) => {
                console.error("Error in asset type grouped over-time plot:", error);
                const plot_element = document.getElementById(plot_element_id);
                if (plot_element) {
                    plot_element.innerText = "Failed to load data for asset type grouped plot.";
                }
            });
    }

    // ── Grouped mode: overlay top-N dandisets (archive view only) ────────────
    if (OVER_TIME_GROUP_BY === "dandisets" && dandiset_id === "archive") {
        const top_dandiset_ids = Object.entries(ALL_DANDISET_TOTALS)
            .filter(([id]) => id !== "archive" && id !== "undetermined")
            .sort((a, b) => b[1].total_bytes_sent - a[1].total_bytes_sent)
            .slice(0, TOP_N_DANDISETS)
            .map(([id]) => id);

        const bin_label_prefix: Record<string, string> = {
            daily: "", weekly: "Week of ", monthly: "Month: ", yearly: "Year: ",
        };

        const per_series_promises = top_dandiset_ids.map((id) =>
            fetch(`${BASE_TSV_URL}/${id}/by_day.tsv`)
                .then((r) => {
                    if (!r.ok) throw new Error(`HTTP ${r.status}`);
                    return r.text();
                })
                .then((text) => {
                    const { dates: raw_dates, bytes: raw_bytes, requests: raw_requests, downloads: raw_downloads, views: raw_views } = parse_by_day_tsv(text);
                    const agg = aggregate_by_timebin(raw_dates, raw_bytes, TIME_AGGREGATION);
                    const agg_req = aggregate_by_timebin(raw_dates, raw_requests, TIME_AGGREGATION);
                    const agg_dl = aggregate_by_timebin(raw_dates, raw_downloads, TIME_AGGREGATION);
                    const agg_views = aggregate_by_timebin(raw_dates, raw_views, TIME_AGGREGATION);
                    return { id, dates: agg.dates, bytes_sent: agg.bytes_sent, requests: agg_req.bytes_sent, downloads: agg_dl.bytes_sent, views: agg_views.bytes_sent };
                })
                .catch((err) => {
                    console.warn(`Skipping dandiset ${id} in grouped view:`, err);
                    return null;
                })
        );

        // Also fetch the archive's by_day.tsv for the table view
        const archive_tsv_url = `${BASE_TSV_URL}/archive/by_day.tsv`;
        const archive_promise = fetch(archive_tsv_url)
            .then((r) => r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`)))
            .then((text) => parse_by_day_tsv(text))
            .catch(() => null);

        return Promise.all([Promise.all(per_series_promises), archive_promise])
            .then(([series_results, archive_data]) => {
                const valid_series = series_results.filter((s): s is { id: string; dates: string[]; bytes_sent: number[]; requests: number[]; downloads: number[]; views: number[] } => s !== null);

                // Compute global bin edges: union of all dandiset bins and archive bins.
                // Aligning every series to the same x-axis eliminates gaps between bars
                // that would otherwise appear when dandisets have different date ranges.
                const global_bin_set = new Set(valid_series.flatMap((s) => s.dates));
                let archive_agg: { dates: string[]; bytes_sent: number[] } | null = null;
                let archive_agg_req: { bytes_sent: number[] } | null = null;
                let archive_agg_dl: { bytes_sent: number[] } | null = null;
                let archive_agg_views: { bytes_sent: number[] } | null = null;
                if (archive_data) {
                    archive_agg = aggregate_by_timebin(archive_data.dates, archive_data.bytes, TIME_AGGREGATION);
                    archive_agg_req = aggregate_by_timebin(archive_data.dates, archive_data.requests, TIME_AGGREGATION);
                    archive_agg_dl = aggregate_by_timebin(archive_data.dates, archive_data.downloads, TIME_AGGREGATION);
                    archive_agg_views = aggregate_by_timebin(archive_data.dates, archive_data.views, TIME_AGGREGATION);
                    archive_agg.dates.forEach((d) => global_bin_set.add(d));
                }
                const global_bins = [...global_bin_set].sort();

                // Align every metric of every series to the global bins, so any
                // of them can be plotted and the rest shown in the hover text.
                const align_to_bins = (dates: string[], values: number[]): number[] => {
                    const by_date = new Map(dates.map((d, idx) => [d, values[idx]]));
                    return global_bins.map((k) => by_date.get(k) || 0);
                };
                const display = (values: number[]) => (USE_CUMULATIVE ? make_cumulative(values) : values);
                const aligned_series = valid_series.map((series) => ({
                    id: series.id,
                    metrics: {
                        bytes: align_to_bins(series.dates, series.bytes_sent),
                        views: align_to_bins(series.dates, series.views),
                        downloads: align_to_bins(series.dates, series.downloads),
                        requests: align_to_bins(series.dates, series.requests),
                    } as Record<string, number[]>,
                }));

                const plot_info = aligned_series.map((series, i) => {
                    const color = DANDISET_BAR_COLORS[i % DANDISET_BAR_COLORS.length];
                    const display_metrics: Record<string, number[]> = {
                        bytes: display(series.metrics.bytes),
                        views: display(series.metrics.views),
                        downloads: display(series.metrics.downloads),
                        requests: display(series.metrics.requests),
                    };
                    const plot_data = display_metrics[OVER_TIME_METRIC] ?? display_metrics.bytes;
                    return {
                        ...(USE_OT_LINE_PLOT
                            ? {
                                type: "scatter", mode: "lines", line: { color },
                                ...(USE_STACKED
                                    ? { stackgroup: "one" }
                                    : { fill: "tozeroy", fillcolor: color_with_alpha(color, 0.2) }),
                            }
                            : { type: "bar", marker: { color } }),
                        name: `DANDI:${series.id}`,
                        x: global_bins,
                        y: plot_data,
                        text: global_bins.map((date, idx) =>
                            `${format_dandiset_label(series.id, DANDISET_TITLES)}<br>${bin_label_prefix[TIME_AGGREGATION]}${date}` +
                            hover_metric_lines(OVER_TIME_METRIC, {
                                bytes: display_metrics.bytes[idx],
                                views: display_metrics.views[idx],
                                downloads: display_metrics.downloads[idx],
                                requests: display_metrics.requests[idx],
                            })
                        ),
                        textposition: "none",
                        hoverinfo: "text",
                    };
                });

                // Build an "Other" series: archive total minus the sum of all top-N dandisets
                if (archive_agg) {
                    const archive_metrics: Record<string, number[]> = {
                        bytes: align_to_bins(archive_agg.dates, archive_agg.bytes_sent),
                        views: align_to_bins(archive_agg.dates, archive_agg_views!.bytes_sent),
                        downloads: align_to_bins(archive_agg.dates, archive_agg_dl!.bytes_sent),
                        requests: align_to_bins(archive_agg.dates, archive_agg_req!.bytes_sent),
                    };
                    // Every metric of "Other" is the archive total less the sum
                    // of the top-N series, differenced after cumulating when the
                    // cumulative view is on, and never allowed below zero.
                    const display_other_metrics: Record<string, number[]> = {};
                    HOVER_METRIC_ORDER.forEach((metric) => {
                        const archive_values = display(archive_metrics[metric]);
                        const top_n_values = display(
                            global_bins.map((_, i) =>
                                aligned_series.reduce((sum, series) => sum + series.metrics[metric][i], 0)
                            )
                        );
                        display_other_metrics[metric] = global_bins.map((_, i) =>
                            Math.max(0, archive_values[i] - top_n_values[i])
                        );
                    });
                    const other_y = display_other_metrics[OVER_TIME_METRIC] ?? display_other_metrics.bytes;
                    plot_info.push({
                        ...(USE_OT_LINE_PLOT
                            ? {
                                type: "scatter", mode: "lines", line: { color: "rgba(150,150,150,0.7)" },
                                ...(USE_STACKED
                                    ? { stackgroup: "one" }
                                    : { fill: "tozeroy", fillcolor: "rgba(150,150,150,0.15)" }),
                            }
                            : { type: "bar", marker: { color: "rgba(150,150,150,0.7)" } }),
                        name: "Other",
                        x: global_bins,
                        y: other_y,
                        text: global_bins.map((date, idx) =>
                            `Other<br>${bin_label_prefix[TIME_AGGREGATION]}${date}` +
                            hover_metric_lines(OVER_TIME_METRIC, {
                                bytes: display_other_metrics.bytes[idx],
                                views: display_other_metrics.views[idx],
                                downloads: display_other_metrics.downloads[idx],
                                requests: display_other_metrics.requests[idx],
                            })
                        ),
                        textposition: "none",
                        hoverinfo: "text",
                    });
                }

                const layout = build_over_time_layout(global_bins, peak_plotted_value(plot_info, USE_STACKED));
                if (!USE_OT_LINE_PLOT) layout.barmode = USE_STACKED ? "stack" : "overlay";
                layout.legend = { title: { text: "Dandiset" } };

                Plotly.newPlot(plot_element_id, plot_info as Plotly.Data[], layout, PLOTLY_CONFIG);
                set_plot_source_url(plot_element_id, archive_tsv_url);

                // Render archive table view even in grouped mode
                const per_bin_titles: Record<string, string> = {
                    daily: "Usage per day", weekly: "Usage per week",
                    monthly: "Usage per month", yearly: "Usage per year",
                };
                const date_col_labels: Record<string, string> = {
                    daily: "Date", weekly: "Week of", monthly: "Month", yearly: "Year",
                };
                if (archive_data && archive_agg) {
                    const count_format = (n: number) => n.toLocaleString();
                    const combined_days = archive_agg.dates.map((date, i) => ({
                        date,
                        bytes: archive_agg!.bytes_sent[i],
                        requests: archive_agg_req!.bytes_sent[i],
                        downloads: archive_agg_dl!.bytes_sent[i],
                        views: archive_agg_views!.bytes_sent[i],
                    }));
                    render_sortable_table("over_time_table", per_bin_titles[TIME_AGGREGATION], [
                        { label: date_col_labels[TIME_AGGREGATION], key: "date",  numeric: false },
                        { label: "Bytes", key: "bytes", numeric: true },
                        { label: "Views", key: "views", numeric: true, format_fn: count_format },
                        { label: "Downloads", key: "downloads", numeric: true, format_fn: count_format },
                        { label: "Requests", key: "requests", numeric: true, format_fn: count_format },
                    ], combined_days, format_bytes, archive_tsv_url);
                }

                apply_view_mode(plot_element_id, "over_time_table", USE_OVER_TIME_TABLE);
            })
            .catch((error) => {
                console.error("Error in grouped over-time plot:", error);
                const plot_element = document.getElementById(plot_element_id);
                if (plot_element) {
                    plot_element.innerText = "Failed to load data for grouped per day plot.";
                }
            });
    }

    // ── Default single-series mode ────────────────────────────────────────────
    const by_day_summary_tsv_url = `${BASE_TSV_URL}/${dandiset_id}/by_day.tsv`;

    return fetch(by_day_summary_tsv_url)
        .then((response) => {
            if (!response.ok) {
                throw new Error(`Failed to fetch TSV file: ${response.statusText}`);
            }
            return response.text();
        })
        .then((text) => {
            const { dates: raw_dates, bytes: raw_bytes, requests: raw_requests, downloads: raw_downloads, views: raw_views } = parse_by_day_tsv(text);

            // Aggregate raw daily data into the selected time bin
            const aggregated = aggregate_by_timebin(raw_dates, raw_bytes, TIME_AGGREGATION);
            const agg_req = aggregate_by_timebin(raw_dates, raw_requests, TIME_AGGREGATION);
            const agg_dl = aggregate_by_timebin(raw_dates, raw_downloads, TIME_AGGREGATION);
            const agg_views = aggregate_by_timebin(raw_dates, raw_views, TIME_AGGREGATION);
            const dates = aggregated.dates;
            const bytes_sent = aggregated.bytes_sent;
            const requests = agg_req.bytes_sent;
            const downloads = agg_dl.bytes_sent;
            const views = agg_views.bytes_sent;

            // Convert to cumulative if the checkbox is checked
            const display = (values: number[]) => (USE_CUMULATIVE ? make_cumulative(values) : values);
            const plot_metrics: Record<string, number[]> = {
                bytes: display(bytes_sent),
                views: display(views),
                downloads: display(downloads),
                requests: display(requests),
            };
            // The selected metric is what the bars/line show; the others stay in
            // the hover text as context.
            const plot_data = plot_metrics[OVER_TIME_METRIC] ?? plot_metrics.bytes;

            // Build hover label prefix based on the selected aggregation
            const bin_label_prefix: Record<string, string> = {
                daily: "",
                weekly: "Week of ",
                monthly: "Month: ",
                yearly: "Year: ",
            };

            const plot_info = [
                {
                    ...(USE_OT_LINE_PLOT
                        ? { type: "scatter", mode: "lines", line: { color: getTheme().accent }, fill: "tozeroy", fillcolor: color_with_alpha(getTheme().accent, 0.2) }
                        : { type: "bar", marker: { color: getTheme().accent } }),
                    x: dates,
                    y: plot_data,
                    text: dates.map((date, index) =>
                        `${bin_label_prefix[TIME_AGGREGATION]}${date}` +
                        hover_metric_lines(OVER_TIME_METRIC, {
                            bytes: plot_metrics.bytes[index],
                            views: plot_metrics.views[index],
                            downloads: plot_metrics.downloads[index],
                            requests: plot_metrics.requests[index],
                        })
                    ),
                    textposition: "none",
                    hoverinfo: "text",
                }
            ];

            // Table view keeps the generic "Usage" wording: its rows are each
            // formatted to their own unit, so no single unit describes them.
            const per_bin_titles: Record<string, string> = {
                daily:   "Usage per day",
                weekly:  "Usage per week",
                monthly: "Usage per month",
                yearly:  "Usage per year",
            };

            const layout = build_over_time_layout(dates, peak_plotted_value(plot_info, USE_STACKED));

            Plotly.newPlot(plot_element_id, plot_info as Plotly.Data[], layout, PLOTLY_CONFIG);
            set_plot_source_url(plot_element_id, by_day_summary_tsv_url);

            // Render table view (sortable by column header click; default: bytes descending)
            const date_col_labels: Record<string, string> = {
                daily:   "Date",
                weekly:  "Week of",
                monthly: "Month",
                yearly:  "Year",
            };
            const count_format = (n: number) => n.toLocaleString();
            const combined_days = dates.map((date, i) => ({ date, bytes: bytes_sent[i], requests: requests[i], downloads: downloads[i], views: views[i] }));
            render_sortable_table("over_time_table", per_bin_titles[TIME_AGGREGATION], [
                { label: date_col_labels[TIME_AGGREGATION], key: "date",  numeric: false },
                { label: "Bytes", key: "bytes", numeric: true },
                { label: "Views", key: "views", numeric: true, format_fn: count_format },
                { label: "Downloads", key: "downloads", numeric: true, format_fn: count_format },
                { label: "Requests", key: "requests", numeric: true, format_fn: count_format },
            ], combined_days, format_bytes, by_day_summary_tsv_url);

            apply_view_mode(plot_element_id, "over_time_table", USE_OVER_TIME_TABLE);
        })
        .catch((error) => {
            console.error("Error:", error);
            const plot_element = document.getElementById(plot_element_id);
            if (plot_element) {
                plot_element.innerText = "Failed to load data for per day plot.";
            }
        });
}

// Function to fetch and render histogram over asset or Dandiset IDs
function load_histogram(dandiset_id: string): Promise<void> | string {
    let by_asset_summary_tsv_url;
    const controls_el = document.getElementById("histogram");
    const plot_element = document.getElementById("histogram_plot");
    const section_el = (plot_element && plot_element.closest('.view-section')) as HTMLElement | null;

    // Suppress entire histogram section if 'undetermined' is selected (nonsensical there)
    if (dandiset_id === "undetermined") {
        if (plot_element) {
            plot_element.innerText = "";
        }
        if (controls_el) controls_el.style.display = "none";
        if (section_el) {
            section_el.style.minHeight = "";
            section_el.style.display = "none";
        }
        return "";
    }

    if (controls_el) controls_el.style.display = "";
    if (section_el) section_el.style.display = "";
    // Restore whichever of the two views is selected, rather than un-hiding the
    // plot unconditionally: in table view an un-hidden plot pushes the table
    // down for as long as the fetch takes, and the height reserved when the new
    // data arrives would cover the two of them stacked.  This also clears any
    // height locked in for the previous Dandiset.
    apply_view_mode("histogram_plot", "histogram_table", USE_HISTOGRAM_TABLE);

    if (dandiset_id === "archive") {
        return load_dandiset_histogram();
    } else {
        by_asset_summary_tsv_url = `${BASE_TSV_URL}/${dandiset_id}/by_asset.tsv`;
        return load_per_asset_histogram(by_asset_summary_tsv_url);
    }
}

function load_dandiset_histogram(): Promise<void> {
    const plot_element_id = "histogram_plot";

    return fetch(ALL_DANDISET_TOTALS_URL)
    .then((response) => {
        if (!response.ok) {
            throw new Error(`Failed to fetch JSON file: ${response.statusText}`);
        }
        return response.json();
    })
    .then((data) => {
        // Exclude 'archive' and cast IDs to strings; sort by bytes descending
        const combined = Object.keys(data)
            .map(dandiset_id => {
                const raw_id = String(dandiset_id);
                const bytes = data[dandiset_id].total_bytes_sent as number;
                const requests = data[dandiset_id].total_number_of_requests as number;
                const downloads = data[dandiset_id].total_number_of_downloads as number;
                const views = data[dandiset_id].total_number_of_views as number;
                // Denominators of the scaled metrics; missing for Dandisets
                // absent from the content derivatives (such as 'undetermined'),
                // in which case the ratios come out as NaN and render as "--".
                const number_of_assets = DANDISET_ASSET_COUNTS[raw_id] ?? NaN;
                const total_size = DANDISET_TOTAL_SIZES[raw_id] ?? NaN;
                return {
                    raw_id,
                    dandiset_id: format_dandiset_label(raw_id, DANDISET_TITLES),
                    title: DANDISET_TITLES[raw_id] ?? "",
                    bytes,
                    requests,
                    downloads,
                    views,
                    bytes_per_size: scaled_metric(bytes, total_size),
                    views_per_asset: scaled_metric(views, number_of_assets),
                    downloads_per_asset: scaled_metric(downloads, number_of_assets),
                    total_size,
                    number_of_assets,
                };
            })
            .sort((a, b) => b.bytes - a.bytes);

        // "Ignore testing datasets" applies to both views: the Dandisets whose
        // usage is dominated by automated testing of the archive lead most of
        // the metrics, the scaled ones especially, and would otherwise be the
        // tallest bars of a plot the setting claims to have filtered.
        const rows = exclude_testing_dandisets(combined, IGNORE_TESTING_DANDISETS);

        // Exclude 'undetermined' from the plot only (the table retains it),
        // along with any Dandiset that has no value for the plotted metric — a
        // scaled metric whose denominator is unknown has no bar to draw.  Bars
        // are ranked by the metric being plotted, so the tallest always leads.
        const plot_combined = rows
            .filter(item => item.raw_id !== "undetermined")
            .filter(item => isFinite(item[HISTOGRAM_METRIC as keyof typeof item] as number))
            .sort((a, b) =>
                (b[HISTOGRAM_METRIC as keyof typeof b] as number) - (a[HISTOGRAM_METRIC as keyof typeof a] as number)
            );

        const sorted_dandiset_ids = plot_combined.map(item => item.dandiset_id);

        const plot_data = [
            {
                ...(USE_HIST_LINE_PLOT
                    ? { type: "scatter", mode: "lines", line: { color: getTheme().accent }, fill: "tozeroy", fillcolor: color_with_alpha(getTheme().accent, 0.2) }
                    : { type: "bar", marker: { color: getTheme().accent } }),
                x: sorted_dandiset_ids,
                y: plot_combined.map(item => item[HISTOGRAM_METRIC as keyof typeof item] as number),
                text: plot_combined.map((item) =>
                    `${item.dandiset_id}` +
                    hover_metric_lines(HISTOGRAM_METRIC, {
                        bytes: item.bytes,
                        views: item.views,
                        downloads: item.downloads,
                        requests: item.requests,
                        [HISTOGRAM_METRIC]: item[HISTOGRAM_METRIC as keyof typeof item] as number,
                    })
                ),
                textposition: "none",
                hoverinfo: "text",
            }
        ];

        const layout = applyTheme({
            bargap: 0,
            title: {
                text: histogram_plot_title(HISTOGRAM_METRIC, peak_plotted_value(plot_data, false), "Dandiset", USE_BINARY),
                font: { size: 24 }
            },
            xaxis: {
                // A Dandiset without a title is labeled by its bare ID, which
                // Plotly would read as a number, laying the bars out by ID with
                // gaps between them rather than ranked side by side.
                type: "category",
                title: {
                    text: "(hover over a bar to see the Dandiset)",
                    font: { size: 12 }
                },
                showticklabels: false,
            },
            yaxis: build_metric_yaxis(HISTOGRAM_METRIC),
        });

        Plotly.newPlot(plot_element_id, plot_data as Plotly.Data[], layout, PLOTLY_CONFIG);
        set_plot_source_url(plot_element_id, ALL_DANDISET_TOTALS_URL);

        // Render table view (sortable by column header click; default: bytes descending)
        const count_format = (n: number) => n.toLocaleString();
        // The content columns are unknown for Dandisets missing from the
        // content derivatives, and show "--" there rather than "NaN".
        const optional_count_format = (n: number) => (isFinite(n) ? count_format(n) : "--");
        const optional_bytes_format = (n: number) => (isFinite(n) ? format_bytes(n) : "--");
        render_sortable_table("histogram_table", "Usage per Dandiset", [
            { label: "Dandiset ID", key: "raw_id", numeric: false },
            { label: "Name", key: "title", numeric: false, link_fn: (row) => dandiset_archive_url(row.raw_id) },
            // The scaled metrics lead, since they are what makes Dandisets of
            // very different sizes comparable; the raw totals they are derived
            // from follow.  Each scaled group sits beside its own denominator:
            // the three per-asset rates with "Total Assets", and "Bytes / Size"
            // with the "Total Bytes" and "Total Size" pair that ends the table.
            // "Total Bytes" stays the default sort so the table's initial
            // ordering still matches the plot beside it.  The metric selector
            // lists the plottable ones in this same order; keep
            // PER_DANDISET_METRIC_ORDER in step when these columns change.
            { label: "Views / Asset", key: "views_per_asset", numeric: true, format_fn: format_ratio },
            { label: "Downloads / Asset", key: "downloads_per_asset", numeric: true, format_fn: format_ratio },
            { label: "Total Assets", key: "number_of_assets", numeric: true, format_fn: optional_count_format },
            { label: "Total Views", key: "views", numeric: true, format_fn: count_format },
            { label: "Total Downloads", key: "downloads", numeric: true, format_fn: count_format },
            // Bytes sent sits next to bytes stored, the two being directly
            // comparable, with "Bytes / Size" — their ratio — leading them.
            { label: "Bytes / Size", key: "bytes_per_size", numeric: true, format_fn: format_ratio },
            { label: "Total Bytes", key: "bytes", numeric: true, default_sort: true },
            { label: "Total Size", key: "total_size", numeric: true, format_fn: optional_bytes_format },
        ], rows, format_bytes, ALL_DANDISET_TOTALS_URL);

        apply_view_mode(plot_element_id, "histogram_table", USE_HISTOGRAM_TABLE);
    })
    .catch((error) => {
        console.error("Error:", error);
        const plot_element = document.getElementById(plot_element_id);
        if (plot_element) {
            while (plot_element.firstChild) {
                plot_element.removeChild(plot_element.firstChild);
            }
        }
    });
}

function load_per_asset_histogram(by_asset_summary_tsv_url: string): Promise<void> {
    const plot_element_id = "histogram_plot";

    return fetch(by_asset_summary_tsv_url)
        .then((response) => {
            if (!response.ok) {
                throw new Error(`Failed to fetch TSV file: ${response.statusText}`);
            }
            return response.text();
        })
        .then((text) => {
            const rows = text.split("\n").filter((row) => row.trim() !== "");
            if (rows.length < 2) {
                throw new Error("TSV file does not contain enough data.");
            }

            const data = rows.slice(1).map((row) => row.split("\t"));

            const asset_names = data.map((row) => {
                let suffix, filename;
                suffix = row[0].split(".").at(-1);
                filename = suffix === "nwb" ? row[0].split("/").at(-1) : row[0];

                return filename;
            });
            const bytes_sent = data.map((row) => parseInt(row[1], 10));
            const requests = data.map((row) => parseInt(row[2] || "0", 10));
            const downloads = data.map((row) => parseInt(row[3] || "0", 10));
            const views = data.map((row) => parseInt(row[4] || "0", 10));

            const combined = asset_names.map((name, idx) => ({ name, bytes: bytes_sent[idx], requests: requests[idx], downloads: downloads[idx], views: views[idx] }));

            // Rank the bars by the metric being plotted, so the tallest leads.
            const plot_combined = [...combined].sort(
                (a, b) =>
                    (b[HISTOGRAM_METRIC as keyof typeof b] as number) - (a[HISTOGRAM_METRIC as keyof typeof a] as number)
            );

            // Use sorted arrays in the plot
            const plot_data = [
                {
                    ...(USE_HIST_LINE_PLOT
                        ? { type: "scatter", mode: "lines", line: { color: getTheme().accent }, fill: "tozeroy", fillcolor: color_with_alpha(getTheme().accent, 0.2) }
                        : { type: "bar", marker: { color: getTheme().accent } }),
                    x: plot_combined.map(item => item.name),
                    y: plot_combined.map(item => item[HISTOGRAM_METRIC as keyof typeof item] as number),
                    text: plot_combined.map((item) =>
                        `${item.name}` +
                        hover_metric_lines(HISTOGRAM_METRIC, {
                            bytes: item.bytes,
                            views: item.views,
                            downloads: item.downloads,
                            requests: item.requests,
                        })
                    ),
                    textposition: "none",
                    hoverinfo: "text",
                }
            ];

            const layout = applyTheme({
                bargap: 0,
                title: {
                    text: histogram_plot_title(HISTOGRAM_METRIC, peak_plotted_value(plot_data, false), "asset", USE_BINARY),
                    font: { size: 24 }
                },
                xaxis: {
                    showticklabels: false,
                },
                yaxis: build_metric_yaxis(HISTOGRAM_METRIC),
            });

            Plotly.newPlot(plot_element_id, plot_data as Plotly.Data[], layout, PLOTLY_CONFIG);
            set_plot_source_url(plot_element_id, by_asset_summary_tsv_url);

            // Render table view (sortable by column header click; default: bytes descending)
            const count_format = (n: number) => n.toLocaleString();
            render_sortable_table("histogram_table", "Usage per asset", [
                { label: "Asset", key: "name", numeric: false },
                { label: "Bytes", key: "bytes", numeric: true },
                { label: "Views", key: "views", numeric: true, format_fn: count_format },
                { label: "Downloads", key: "downloads", numeric: true, format_fn: count_format },
                { label: "Requests", key: "requests", numeric: true, format_fn: count_format },
            ], combined, format_bytes, by_asset_summary_tsv_url);

            apply_view_mode(plot_element_id, "histogram_table", USE_HISTOGRAM_TABLE);
        })
        .catch((error) => {
            console.error("Error:", error);
            const plot_element = document.getElementById(plot_element_id);
            if (plot_element) {
                while (plot_element.firstChild) {
                    plot_element.removeChild(plot_element.firstChild);
                }
            }
        });
}

// Function to fetch and render one cloud provider's regions as a table
function load_cloud_histogram(dandiset_id: string, provider: "AWS" | "GCP", element_id: string): Promise<void> {
    const element = document.getElementById(element_id);
    if (!element) return Promise.resolve();

    const by_region_summary_tsv_url = `${BASE_TSV_URL}/${dandiset_id}/by_region.tsv`;

    return fetch(by_region_summary_tsv_url)
        .then((response) => {
            if (!response.ok) {
                throw new Error(`Failed to fetch TSV file: ${response.statusText}`);
            }
            return response.text();
        })
        .then((text) => {
            const rows = text.split("\n").filter((row) => row.trim() !== "");
            if (rows.length < 2) {
                element.innerHTML = "";
                return;
            }

            const data = rows.slice(1).map((row) => row.split("\t"));
            const subregion_data: Array<{ name: string; bytes: number; requests: number; downloads: number; views: number }> = [];

            data.forEach((row) => {
                const region = row[0];
                if (!region.startsWith(`${provider}/`)) return;
                const region_clipped = region.replace(`${provider}/`, "");
                const bytes = parseInt(row[1], 10);
                const requests = parseInt(row[2] || "0", 10);
                const downloads = parseInt(row[3] || "0", 10);
                const views = parseInt(row[4] || "0", 10);
                subregion_data.push({ name: region_clipped, bytes, requests, downloads, views });
            });

            subregion_data.sort((a, b) => b.bytes - a.bytes);

            if (subregion_data.length === 0) {
                element.innerHTML = "";
                return;
            }

            const total_bytes = subregion_data.reduce((acc, item) => acc + item.bytes, 0);
            const count_format = (n: number) => n.toLocaleString();

            render_sortable_table(element_id, `${format_bytes(total_bytes)} sent to ${provider} data centers`, [
                { label: `${provider} Region`, key: "name", numeric: false },
                { label: "Bytes", key: "bytes", numeric: true },
                { label: "Views", key: "views", numeric: true, format_fn: count_format },
                { label: "Downloads", key: "downloads", numeric: true, format_fn: count_format },
                { label: "Requests", key: "requests", numeric: true, format_fn: count_format },
            ], subregion_data, format_bytes, by_region_summary_tsv_url);
        })
        .catch((error) => {
            console.error("Error:", error);
            if (element) element.innerHTML = "";
        });
}

// Function to fetch and render the per-provider cloud region tables (AWS and GCP)
function load_cloud_histograms(dandiset_id: string): Promise<void[]> {
    return Promise.all([
        load_cloud_histogram(dandiset_id, "AWS", "aws_histogram"),
        load_cloud_histogram(dandiset_id, "GCP", "gcp_histogram"),
    ]);
}

// Load the generated region table (cached after first load).  A failure here is
// not fatal to the geography section: the labels fall back to the raw codes and
// the choropleth to matching subdivisions by name, so the request is made once
// and its outcome shared by everything that reads a region key.
let REGION_INFO_PROMISE: Promise<void> | null = null;
function load_region_info(): Promise<void> {
    REGION_INFO_PROMISE ??= fetch("region_info.json")
        .then(r => { if (!r.ok) throw new Error("Failed to fetch region info"); return r.json(); })
        .then(data => { REGION_INFO = data as RegionInfo; })
        .catch(error => { console.error("Error loading region info:", error); });
    return REGION_INFO_PROMISE;
}

// Split a region key from by_region.tsv against the loaded region table
function parse_region(region: string): ParsedRegion {
    return parse_region_key(region, REGION_INFO);
}

// Load TopoJSON and name aliases (cached after first load)
function load_choropleth_data(): Promise<void[]> {
    const promises: Promise<void>[] = [load_region_info()];
    if (!GEOJSON_DATA) {
        promises.push(
            fetch("gadm_admin1_simplified.topojson")
                .then(r => { if (!r.ok) throw new Error("Failed to fetch TopoJSON"); return r.json(); })
                .then((topoData: any) => {
                    const objectName = Object.keys(topoData.objects)[0];
                    GEOJSON_DATA = topojsonFeature(topoData, topoData.objects[objectName]) as unknown as { features: any[] };
                })
        );
    }
    if (!NAME_ALIASES) {
        promises.push(
            fetch("name_aliases.json")
                .then(r => { if (!r.ok) throw new Error("Failed to fetch name aliases"); return r.json(); })
                .then(data => { NAME_ALIASES = data; })
        );
    }
    return Promise.all(promises);
}

// Build lookups from "iso2/normalized name" to feature index for fast matching.
// The names are normalized here as well as on the way in, so that a boundary
// GADM spells with an accent is still found by a summary that spells it without.
function build_geojson_lookup(): { lookup: Record<string, number>; country_lookup: Record<string, Array<[string, number]>> } {
    const lookup: Record<string, number> = {};
    const country_lookup: Record<string, Array<[string, number]>> = {};
    GEOJSON_DATA!.features.forEach((feature, idx) => {
        const iso2 = feature.properties.iso2;
        const name_norm = normalize_region_name(feature.properties.name_norm);
        if (iso2 && name_norm && name_norm.length > 1) {
            const key = `${iso2}/${name_norm}`;
            lookup[key] = idx;
            if (!country_lookup[iso2]) country_lookup[iso2] = [];
            country_lookup[iso2].push([name_norm, idx]);
        }
    });
    return { lookup, country_lookup };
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

// Match a TSV region key to a GeoJSON feature index
function match_region_to_feature(region: string, lookup: Record<string, number>, country_lookup: Record<string, Array<[string, number]>>): number {
    const parsed = parse_region(region);
    if (parsed.kind !== "subdivision") return -1;
    let country_code = parsed.country_code as string;
    let subdivision_name = parsed.subdivision_name as string;

    // An ISO 3166-2 code whose boundary the generated table already knows needs
    // no matching by name: the two datasets were reconciled by coordinate when
    // the table was built, including where they divide a country differently.
    if (parsed.gadm_name && !(country_code in COUNTRY_REMAPPING)) {
        const generated_key = `${country_code}/${normalize_region_name(parsed.gadm_name)}`;
        if (generated_key in lookup) return lookup[generated_key];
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
    if (direct_key in lookup) return lookup[direct_key];

    // Try alias match
    if (NAME_ALIASES && NAME_ALIASES[country_code]) {
        const aliased = NAME_ALIASES[country_code][norm_name];
        if (aliased) {
            const alias_key = `${country_code}/${normalize_region_name(aliased)}`;
            if (alias_key in lookup) return lookup[alias_key];
        }
    }

    // Try partial/substring match as last resort
    if (country_lookup && country_lookup[country_code]) {
        for (const [feat_norm, feat_idx] of country_lookup[country_code]) {
            if (norm_name.length > 3 && (feat_norm.includes(norm_name) || norm_name.includes(feat_norm))) {
                return feat_idx;
            }
        }
    }

    return -1;
}

// Function to populate top regions table from TSV data
function load_top_regions_table(by_region_summary_tsv_url: string): Promise<void> {
    return fetch(by_region_summary_tsv_url)
        .then((response) => {
            if (!response.ok) throw new Error("Failed to fetch TSV");
            return response.text();
        })
        .then((text) => {
            const rows = text.split("\n").filter((row) => row.trim() !== "");
            if (rows.length < 2) {
                const el = document.getElementById("top_regions_table");
                if (el) el.innerHTML = "";
                return;
            }

            const data = rows.slice(1).map((row) => row.split("\t"));

            // Filter out cloud regions, sort by bytes descending.  The region
            // is shown by name rather than by the ISO codes it arrives as, and
            // rows that resolve to the same place are summed: while the archive
            // is being reprocessed one place can arrive both under an ISO 3166-2
            // code and under the subdivision name it used to be reported by, and
            // the choropleth already counts the two as one region.
            type RegionTotals = { region: string; bytes: number; requests: number; downloads: number; views: number };
            const totals_by_region = new Map<string, RegionTotals>();
            data.forEach((row) => {
                const parsed = parse_region(row[0]);
                if (parsed.kind === "cloud") return;
                const totals = totals_by_region.get(parsed.label) ??
                    { region: parsed.label, bytes: 0, requests: 0, downloads: 0, views: 0 };
                totals.bytes += parseInt(row[1], 10) || 0;
                totals.requests += parseInt(row[2] || "0", 10) || 0;
                totals.downloads += parseInt(row[3] || "0", 10) || 0;
                totals.views += parseInt(row[4] || "0", 10) || 0;
                totals_by_region.set(parsed.label, totals);
            });
            const regions = Array.from(totals_by_region.values());

            if (regions.length === 0) {
                const el = document.getElementById("top_regions_table");
                if (el) el.innerHTML = "";
                return;
            }

            const count_format = (n: number) => n.toLocaleString();
            render_sortable_table("top_regions_table", "Usage per region", [
                { label: "Region", key: "region", numeric: false },
                { label: "Bytes", key: "bytes", numeric: true },
                { label: "Views", key: "views", numeric: true, format_fn: count_format },
                { label: "Downloads", key: "downloads", numeric: true, format_fn: count_format },
                { label: "Requests", key: "requests", numeric: true, format_fn: count_format },
            ], regions, format_bytes, by_region_summary_tsv_url);
        })
        .catch(() => {
            const el = document.getElementById("top_regions_table");
            if (el) el.innerHTML = "";
        });
}

// Function to fetch and render heatmap over geography
function load_geographic_heatmap(dandiset_id: string): Promise<void | void[] | [void, void]> {
    const plot_element_id = "geography_heatmap";
    const by_region_summary_tsv_url = `${BASE_TSV_URL}/${dandiset_id}/by_region.tsv`;

    // Clear any locked height from the previous dandiset before reapplying view mode
    const mapEl = document.getElementById(plot_element_id);
    const section_el = (mapEl && mapEl.closest('.view-section')) as HTMLElement | null;
    if (section_el) section_el.style.minHeight = "";

    // Every view here labels regions from the region table, so all of them wait
    // on it rather than each racing the same request.
    const topRegionsPromise = load_region_info()
        .then(() => load_top_regions_table(by_region_summary_tsv_url));

    // Apply the current view mode each time geo data reloads
    apply_geo_view_mode(GEO_VIEW);

    if (GEO_VIEW === "regions") {
        return Promise.all([
            topRegionsPromise,
            load_geographic_choropleth(dandiset_id, plot_element_id, by_region_summary_tsv_url),
        ]);
    }

    // Table / AWS / GCP view: tables already populated above, nothing more to render
    if (GEO_VIEW !== "points") return topRegionsPromise;

    const pointsPromise = Promise.all([
        load_region_info(),
        REGION_COORDINATES_PROMISE,
        fetch(by_region_summary_tsv_url).then((response) => {
            if (!response.ok) {
                throw new Error(`Failed to fetch TSV file: ${response.statusText}`);
            }
            return response.text();
        }),
    ])
        .then(([, , text]) => {
            // Every marker on this map is placed by these coordinates, so a map
            // drawn without them is an empty one; say so rather than show it.
            if (Object.keys(REGION_CODES_TO_LATITUDE_LONGITUDE).length === 0) {
                throw new Error("Region coordinates not loaded");
            }

            const rows = text.split("\n").filter((row) => row.trim() !== "");
            if (rows.length < 2) {
                throw new Error("TSV file does not contain enough data.");
            }

            const data = rows
                .slice(1)
                .map((row) => row.split("\t"))
                .sort((a, b) => parseInt(a[1], 10) - parseInt(b[1], 10));

            const latitudes: number[] = [];
            const longitudes: number[] = [];
            const bytes_sent: number[] = [];
            const hover_texts: string[] = [];

            data.forEach((row) => {
                const region = row[0];
                const bytes = parseInt(row[1], 10);
                const requests = parseInt(row[2] || "0", 10);
                const downloads = parseInt(row[3] || "0", 10);
                const views = parseInt(row[4] || "0", 10);
                const coordinates = REGION_CODES_TO_LATITUDE_LONGITUDE[region];
                const human_readable_bytes_sent = format_bytes(bytes);

                if (coordinates) {
                    latitudes.push(coordinates.latitude);
                    longitudes.push(coordinates.longitude);
                    bytes_sent.push(bytes);
                    hover_texts.push(
                        `${parse_region(region).label}<br>${human_readable_bytes_sent}` +
                        hover_metric("Requests", requests) +
                        hover_metric("Downloads", downloads) +
                        hover_metric("Views", views)
                    );
                }
            });

            const plot_info = [
                {
                    type: "scattergeo",
                    mode: "markers",
                    lat: latitudes,
                    lon: longitudes,
                    marker: {
                        symbol: "circle",
                        size: bytes_sent.map((bytes) => Math.log(bytes) * 0.5),
                        color: bytes_sent.map(bytes => Math.log10(Math.max(1, bytes))),
                        colorscale: "Viridis",
                        colorbar: {
                            title: "Bytes (log scale)",
                            tickvals: [3, 6, 9, 12],
                            ticktext: ["1 KB", "1 MB", "1 GB", "1 TB"],
                            ticks: "outside",
                            tickfont: colorbar_font(),
                        },
                        opacity: 0.9,
                    },
                    text: hover_texts,
                    textposition: "none",
                    hoverinfo: "text",
                },
            ];

            // The points map opens on the same part of the world as the
            // choropleth, rather than on the whole of it: a phone-width map of
            // every region at once is unreadable, and the world's coastlines
            // are drawn a point at a time here rather than by MapLibre.
            const points_element = document.getElementById(plot_element_id);
            const default_view = default_points_view(
                points_element ? points_element.offsetWidth : 800,
                points_element ? points_element.offsetHeight : 450,
            );

            const layout = applyTheme({
                title: {
                    text: "Usage by region",
                    font: { size: 24 },
                },
                geo: {
                    projection: { type: "equirectangular" },
                    lonaxis: { range: default_view.longitude_range },
                    lataxis: { range: default_view.latitude_range },
                    bgcolor: getTheme().surface,
                    lakecolor: getTheme().bg,
                    landcolor: getTheme().border,
                    showocean: true,
                    oceancolor: getTheme().bg,
                    showlakes: true,
                    showland: true,
                    countrycolor: getTheme().border,
                },
            });

            Plotly.newPlot(plot_element_id, plot_info as Plotly.Data[], layout, PLOTLY_CONFIG);
            set_plot_source_url(plot_element_id, by_region_summary_tsv_url);
        })
        .catch((error) => {
            console.error("Error:", error);
            const plot_element = document.getElementById(plot_element_id);
            if (plot_element) {
                plot_element.innerText = "Failed to load data for geographic heatmap.";
            }
        });

    return Promise.all([topRegionsPromise, pointsPromise]);
}

// Land and the borders between countries, worked out of WORLD_TOPOLOGY the
// first time the map is drawn.
let WORLD_BASEMAP: { land: object; borders: object } | null = null;

/**
 * A ring of [longitude, latitude] points made continuous across the
 * antimeridian.  The data is drawn on a sphere, where a ring may step from 179°
 * to -179°; MapLibre draws in the plane, where that step would cross the whole
 * map, so each such step is unwound into longitudes beyond ±180° instead, which
 * MapLibre draws on the neighboring copy of the world.  A ring that comes back
 * a whole turn round goes round a pole (Antarctica's), and is closed along it.
 */
function unwrap_ring(ring: number[][]): number[][] {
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
function world_basemap_geometry(): { land: object; borders: object } {
    const topology = WORLD_TOPOLOGY as any;
    const land = topojsonFeature(topology, topology.objects.land) as any;
    // The land comes as MultiPolygons: lists of polygons, each a list of rings
    for (const feature of land.features) {
        for (const polygon of feature.geometry.coordinates) {
            polygon.forEach((ring: number[][], i: number) => (polygon[i] = unwrap_ring(ring)));
        }
    }
    const borders = {
        type: "Feature",
        properties: {},
        geometry: topojsonMesh(topology, topology.objects.countries, (a: unknown, b: unknown) => a !== b),
    };
    return { land, borders };
}

/**
 * The basemap the choropleth is drawn over, in the given theme: water, land
 * and country borders, from data shipped with the page.  It names no URL, so
 * drawing the map sends nothing about the visitor to anyone, and has nothing
 * to fail to load.  It carries no place names, which would need font files.
 */
function world_basemap_style(theme: typeof DARK_THEME): object {
    WORLD_BASEMAP ??= world_basemap_geometry();
    return {
        version: 8,
        sources: {
            land: { type: "geojson", data: WORLD_BASEMAP.land },
            borders: { type: "geojson", data: WORLD_BASEMAP.borders },
        },
        // No layer is named for water: Plotly draws the choropleth just above
        // a layer whose id starts with "water", which here would put it below
        // the land, out of sight.
        layers: [
            { id: "sea", type: "background", paint: { "background-color": theme.mapWater } },
            { id: "land", type: "fill", source: "land", paint: { "fill-color": theme.mapLand } },
            { id: "borders", type: "line", source: "borders", paint: { "line-color": theme.mapBorder, "line-width": 0.6 } },
        ],
    };
}

// Function to fetch and render choropleth over geography
function load_geographic_choropleth(dandiset_id: string, plot_element_id: string, by_region_summary_tsv_url: string): Promise<void> {
    const theme = getTheme();
    return Promise.all([
        load_choropleth_data(),
        fetch(by_region_summary_tsv_url).then(r => {
            if (!r.ok) throw new Error(`Failed to fetch TSV file: ${r.statusText}`);
            return r.text();
        }),
    ])
    .then(([, text]) => {
        // load_choropleth_data() either assigns the boundaries or rejects into
        // the catch below, so by here there are always boundaries to paint.
        const features = GEOJSON_DATA!.features;

        const rows = text.split("\n").filter((row) => row.trim() !== "");
        if (rows.length < 2) {
            throw new Error("TSV file does not contain enough data.");
        }

        const data = rows.slice(1).map((row) => row.split("\t"));
        const { lookup, country_lookup } = build_geojson_lookup();

        // Accumulate bytes, requests, and downloads per feature
        const feature_bytes = new Array(features.length).fill(0);
        const feature_requests = new Array(features.length).fill(0);
        const feature_downloads = new Array(features.length).fill(0);
        const feature_views = new Array(features.length).fill(0);
        const add_to_feature = (idx: number, row: string[]) => {
            feature_bytes[idx] += parseInt(row[1], 10) || 0;
            feature_requests[idx] += parseInt(row[2] || "0", 10) || 0;
            feature_downloads[idx] += parseInt(row[3] || "0", 10) || 0;
            feature_views[idx] += parseInt(row[4] || "0", 10) || 0;
        };

        if (GEO_RESOLUTION === "countries") {
            // Every boundary of a country is painted with that country's whole
            // total, and the borders between them are not drawn, so the country
            // reads as one shape.  Merging the boundaries into one instead
            // would be the obvious way round and is a trap: a merged Russia or
            // United States spans the antimeridian, which the filter below
            // drops, and the largest sources would vanish from the map.
            const rows_by_country = new Map<string, string[][]>();
            data.forEach((row) => {
                const parsed = parse_region(row[0]);
                const country_code = parsed.country_code;
                // Cloud regions and the placeless keys have no country to paint.
                if (!country_code) return;
                // GADM files these under China rather than as countries.
                const painted_as = country_code === "HK" || country_code === "MO" ? "CN" : country_code;
                const rows = rows_by_country.get(painted_as) ?? [];
                rows.push(row);
                rows_by_country.set(painted_as, rows);
            });
            features.forEach((feature, idx) => {
                for (const row of rows_by_country.get(feature.properties.iso2) ?? []) add_to_feature(idx, row);
            });
        } else {
            data.forEach((row) => {
                const idx = match_region_to_feature(row[0], lookup, country_lookup);
                if (idx >= 0) add_to_feature(idx, row);
            });
        }

        // Build a filtered GeoJSON with only features that have data
        const filtered_features: any[] = [];
        const z_values: number[] = [];
        const hover_texts: string[] = [];

        // How far around the globe one polygon's vertices reach.
        function lon_span(polygon: any) {
            let minLon = Infinity, maxLon = -Infinity;
            function scanCoords(coords: any) {
                if (typeof coords[0] === "number") {
                    if (coords[0] < minLon) minLon = coords[0];
                    if (coords[0] > maxLon) maxLon = coords[0];
                } else {
                    for (const c of coords) scanCoords(c);
                }
            }
            scanCoords(polygon);
            return maxLon - minLon;
        }

        // A polygon reaching more than half way around the globe is one that
        // crosses the antimeridian, which Plotly fills across the whole width
        // of the map rather than across the strait it really spans.  Only such
        // polygons are dropped: measuring a whole feature instead took Alaska
        // off the map for the sake of its Aleutian islands, mainland and all,
        // and left a hole in the United States.
        function without_antimeridian_polygons(feature: any) {
            const geometry = feature.geometry;
            if (!geometry) return null;
            if (geometry.type === "Polygon") {
                return lon_span(geometry.coordinates) > 180 ? null : feature;
            }
            if (geometry.type !== "MultiPolygon") return feature;
            const kept = geometry.coordinates.filter((polygon: any) => lon_span(polygon) <= 180);
            if (kept.length === 0) return null;
            if (kept.length === geometry.coordinates.length) return feature;
            return { ...feature, geometry: { ...geometry, coordinates: kept } };
        }

        feature_bytes.forEach((bytes, idx) => {
            if (bytes > 0) {
                const feature = without_antimeridian_polygons(features[idx]);
                if (!feature) return;
                const name = feature.properties.name;
                const iso2 = feature.properties.iso2;
                filtered_features.push(feature);
                z_values.push(Math.log10(bytes));
                const country_name = REGION_INFO?.alpha2_to_country_name[iso2] ?? iso2;
                // In the country view every boundary of a country carries that
                // country's total, so naming the boundary would misreport it.
                const place = GEO_RESOLUTION === "countries" ? country_name : `${name}, ${country_name}`;
                hover_texts.push(
                    `${place}<br>${format_bytes(bytes)}` +
                    hover_metric("Requests", feature_requests[idx]) +
                    hover_metric("Downloads", feature_downloads[idx]) +
                    hover_metric("Views", feature_views[idx])
                );
            }
        });

        const filtered_geojson = {
            type: "FeatureCollection",
            features: filtered_features,
        };

        const locations = filtered_features.map(f => f.properties.id);

        // What the hover shows for each region, keyed by the id the map knows
        // the region by, since the hover reads the region out of the map.
        const hover_text_by_id = new Map<string, string>(
            locations.map((id: string, index: number) => [String(id), hover_texts[index]]),
        );

        // Compute colorbar ticks based on data range
        const colorbar_config = (function() {
            const allTicks = [3, 6, 9, 12, 15];
            const allLabels = ["1 KB", "1 MB", "1 GB", "1 TB", "1 PB"];
            if (z_values.length === 0) return { title: "Bytes (log scale)", ticks: "outside", tickfont: colorbar_font() };
            const zMin = Math.min(...z_values);
            const zMax = Math.max(...z_values);
            let vals = allTicks.filter(v => v >= zMin - 1 && v <= zMax + 1);
            let texts = vals.map(v => allLabels[allTicks.indexOf(v)]);
            if (vals.length < 2) {
                const lo = Math.floor(zMin);
                const hi = Math.ceil(zMax);
                vals = lo === hi ? [lo, lo + 1] : [lo, hi];
                texts = vals.map(v => {
                    const tickIdx = allTicks.indexOf(v);
                    return tickIdx >= 0 ? allLabels[tickIdx] : "10^" + v;
                });
            }
            return { title: "Bytes (log scale)", tickvals: vals, ticktext: texts, ticks: "outside", tickfont: colorbar_font() };
        })();

        const plot_info = [
                {
                    type: "choroplethmap",
                    geojson: filtered_geojson,
                    featureidkey: "properties.id",
                    locations: locations,
                    z: z_values,
                    text: hover_texts,
                    // Plotly draws a map's hover label where the region it
                    // names is, in longitude and latitude.  That is the one
                    // place it cannot always go: the map is a window onto a
                    // world that carries on past both of its edges, so a
                    // region reaching one of them — the eastern tip of Russia
                    // — is labelled off the side of the map, or at the far
                    // side of it.  The hover is done by the page instead, in
                    // the map's own pixels; "skip" leaves Plotly out of it.
                    hoverinfo: "skip",
                    colorscale: "YlOrRd",
                    reversescale: true,
                    colorbar: colorbar_config,
                    marker: {
                        line: {
                            color: "white",
                            // Borders are drawn between subdivisions but not
                            // between the boundaries making up one country,
                            // which would otherwise show through its fill.
                            width: GEO_RESOLUTION === "countries" ? 0 : 0.5,
                        },
                        // Whole countries are drawn opaque: at 0.8 the fills of
                        // two adjacent boundaries blend at their shared edge and
                        // leave a seam, which subdivides a country that is meant
                        // to read as one shape.
                        opacity: GEO_RESOLUTION === "countries" ? 1 : 0.8,
                    },
                },
            ];

            const mapEl = document.getElementById(plot_element_id);
            const mapWidth = mapEl ? mapEl.offsetWidth : 800;

            // Plotly does not wrap annotation text, so on a map too narrow to
            // hold the attribution on one line it runs off the side of the
            // page.  The credits are broken onto a line each below the width
            // that line needs (ATTRIBUTION_ONE_LINE_PX, at the font size set
            // in the annotation), which no credit on its own exceeds.
            const ATTRIBUTION_ONE_LINE_PX = 430;
            const attribution_credits = [
                'Geographic boundaries are defined by <a href="https://gadm.org/" target="_blank">GADM v4.1</a>',
                'Basemap from <a href="https://www.naturalearthdata.com/" target="_blank">Natural Earth</a>',
            ];
            const is_narrow_map = mapWidth - 24 < ATTRIBUTION_ONE_LINE_PX;
            const attribution_text = is_narrow_map
                ? attribution_credits.join("<br>")
                : attribution_credits.join(" | ");

            // Plotly's default margins leave room for the axis labels of a
            // cartesian plot, which a map has none of.  They cost nothing on a
            // wide map but eat most of a narrow one, so the side and bottom
            // ones are trimmed back there — the bottom only as far as the
            // credits, a line each, drawn below the map in it.  The right and
            // top margins are left at their defaults: the right is where the
            // colorbar and its tick labels sit, and the top is what holds the
            // title clear of the mode bar drawn over the first row of the
            // plot, which a touch device shows for good rather than only while
            // hovered.
            const narrow_map_margin = { l: 8, b: 56 };

            // The map is drawn inside those margins, so it is narrower than
            // the element holding it, and it is the map the default view has
            // to fit the world across.
            const PLOTLY_DEFAULT_SIDE_MARGIN_PX = 80;
            const default_view = default_choropleth_view(
                mapWidth,
                mapWidth - (is_narrow_map ? narrow_map_margin.l : PLOTLY_DEFAULT_SIDE_MARGIN_PX) - PLOTLY_DEFAULT_SIDE_MARGIN_PX,
            );

        const layout = applyTheme({
            title: {
                text: "Usage by region",
                font: { size: 24 },
            },
            ...(is_narrow_map ? { margin: narrow_map_margin } : {}),
            // The credits are hung from the map's bottom-left corner into the
            // margin below it, so that they cover none of the map.
            annotations: [
                {
                    text: attribution_text,
                    showarrow: false,
                    xref: "paper",
                    yref: "paper",
                    x: 0,
                    y: 0,
                    xanchor: "left",
                    yanchor: "top",
                    yshift: -4,
                    align: "left",
                    font: {
                        size: 10,
                        color: getTheme().textSecondary,
                    },
                },
            ],
        });
        (layout as any).map = {
            style: world_basemap_style(theme),
            center: default_view.center,
            zoom: default_view.zoom,
            minzoom: default_view.min_zoom,
        };

        // Returned so that a draw that fails, or anything thrown while wiring
        // up the map it drew, reaches the catch below rather than going
        // unhandled.
        return Plotly.newPlot(plot_element_id, plot_info as Plotly.Data[], layout, PLOTLY_CONFIG).then(() => {
            set_plot_source_url(plot_element_id, by_region_summary_tsv_url);
            const el = document.getElementById(plot_element_id);
            if (el && (el as any)._fullLayout && (el as any)._fullLayout.map && (el as any)._fullLayout.map._subplot) {
                const map = (el as any)._fullLayout.map._subplot.map;
                if (map && map.setMinZoom) map.setMinZoom(default_view.min_zoom);
            }
            attach_map_hover_label(plot_element_id, hover_text_by_id);
        });
    })
    .catch((error) => {
        console.error("Error:", error);
        const plot_element = document.getElementById(plot_element_id);
        if (plot_element) {
            plot_element.innerText = "Failed to load data for geographic choropleth.";
        }
    });
}

/**
 * Draws the choropleth's hover label, beside the pointer and inside the map.
 *
 * Plotly's own map label is anchored to the region it names, which on a map
 * that is a window onto a larger world puts it off the side of the map for
 * anything reaching an edge — so the trace is drawn with `hoverinfo: "skip"`
 * and the hover done here instead.
 *
 * It is done through MapLibre rather than through Plotly's hover events, which
 * a redraw quietly stops delivering: after the plot is redrawn — switching
 * resolution does that — `plotly_hover` stops reaching handlers registered on
 * it, whether they were registered before the redraw or after it, and the map
 * goes silent.  MapLibre's own events have no such lifecycle, and the map
 * already knows which region is under the pointer.
 *
 * @param plot_element_id - The plot holding the map.
 * @param hover_text_by_id - What to show for each region, by the id the map's
 *                           features carry.  Replaced on every redraw.
 */
function attach_map_hover_label(plot_element_id: string, hover_text_by_id: Map<string, string>) {
    const plot_element = document.getElementById(plot_element_id) as HTMLElement | null;
    const map = (plot_element as any)?._fullLayout?.map?._subplot?.map;
    if (!plot_element || !map) return;

    // The texts are the one thing a redraw changes, so they are handed over
    // each time; everything else below is set up once.
    const state = plot_element as any;
    state.__hover_texts = hover_text_by_id;

    // The label is drawn inside the plot, so the plot has to be what it is
    // positioned against.
    if (getComputedStyle(plot_element).position === "static") plot_element.style.position = "relative";

    // Guarded on the map rather than on the plot: a redraw can leave a new
    // MapLibre map behind, and handlers on the one it replaced are never
    // called again.
    if (map.__hover_label_attached) return;
    map.__hover_label_attached = true;

    const label_element = () => {
        let label = plot_element.querySelector(".map-hover-label") as HTMLDivElement | null;
        if (!label) {
            // Redrawing the plot takes the label with it, so it is looked up
            // rather than held on to.
            label = document.createElement("div");
            label.className = "map-hover-label";
            plot_element.appendChild(label);
        }
        return label;
    };

    const hide = () => {
        const label = plot_element.querySelector(".map-hover-label") as HTMLDivElement | null;
        if (label) label.style.visibility = "hidden";
    };

    /** The map's fill layers for the choropleth, which a redraw renames. */
    const region_layers = () =>
        map
            .getStyle()
            .layers.filter((layer: any) => layer.type === "fill" && layer.id.includes("plotly-trace-layer"))
            .map((layer: any) => layer.id);

    map.on("mousemove", (event: any) => {
        const layers = region_layers();
        const under_pointer = layers.length > 0 ? map.queryRenderedFeatures(event.point, { layers }) : [];
        const id = under_pointer[0]?.id ?? under_pointer[0]?.properties?.id;
        const text = id === undefined ? undefined : (state.__hover_texts as Map<string, string>).get(String(id));
        if (text === undefined) {
            hide();
            return;
        }

        const label = label_element();
        // The hover text is built with <br> between its lines, so it is split
        // back apart and written as text rather than as markup.
        const lines: Node[] = [];
        text.split("<br>").forEach((line, index) => {
            if (index > 0) lines.push(document.createElement("br"));
            lines.push(document.createTextNode(line));
        });
        label.replaceChildren(...lines);

        // Measured while still hidden, so that it is never shown at the last
        // hover's position before being moved to this one.
        label.style.visibility = "hidden";
        const size = label.getBoundingClientRect();
        const at = hover_label_position(
            { x: event.originalEvent.clientX, y: event.originalEvent.clientY },
            size,
            drawn_map_bounds(plot_element),
        );
        const origin = plot_element.getBoundingClientRect();
        label.style.left = `${at.left - origin.left}px`;
        label.style.top = `${at.top - origin.top}px`;
        label.style.visibility = "visible";
    });

    map.on("mouseout", hide);
}

/**
 * The rectangle the map itself is drawn into, which is the plot less the
 * margins Plotly leaves around it — the colorbar's column among them, which a
 * label has no business being drawn over.
 */
function drawn_map_bounds(plot_element: HTMLElement): { left: number; top: number; width: number; height: number } {
    const canvas = plot_element.querySelector(".maplibregl-canvas");
    const box = (canvas ?? plot_element).getBoundingClientRect();
    return { left: box.left, top: box.top, width: box.width, height: box.height };
}

// format_bytes delegates to the pure utility, passing the current binary/decimal setting.
function format_bytes(bytes: number, decimals = 2): string {
    return format_bytes_pure(bytes, decimals, USE_BINARY);
}
