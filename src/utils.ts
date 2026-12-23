/**
 * Pure utility functions shared across the application.
 * All exports here are side-effect-free and have no DOM or Plotly dependencies,
 * making them straightforward to unit test.
 */

// ── The page's closed sets of choices ────────────────────────────────────────
//
// Each is listed once, and its type derived from the list, so that a table
// keyed by one (a Record) does not compile while it lacks a member.  The first
// member is the page's default.

/** The time bins the over-time section can be aggregated into. */
export const TIME_AGGREGATIONS = ["daily", "weekly", "monthly", "yearly"] as const;
export type TimeAggregation = (typeof TIME_AGGREGATIONS)[number];

/** How the over-time plot can be split into series. */
export const OVER_TIME_GROUPINGS = ["none", "dandisets", "asset_type"] as const;
export type OverTimeGrouping = (typeof OVER_TIME_GROUPINGS)[number];

/** The views of the geographic section: the two maps, then its three tables. */
export const GEO_VIEWS = ["regions", "points", "table", "aws", "gcp"] as const;
export type GeoView = (typeof GEO_VIEWS)[number];

/** How finely the region map can divide the world. */
export const GEO_RESOLUTIONS = ["countries", "subdivisions"] as const;
export type GeoResolution = (typeof GEO_RESOLUTIONS)[number];

/** `value` (typically read from the URL or a control) if it is one of `allowed`, and `fallback` otherwise. */
export function one_of<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
    return allowed.find((member) => member === value) ?? fallback;
}

/** Everything the page says about one kind of time bin. */
interface TimeBin {
    /** Ends the plot's title, after the unit. */
    title_suffix: string;
    /** Plotly's format for the dates along the x-axis. */
    tick_format: string;
    axis_title: string;
    /** Precedes the date in hover text. */
    hover_prefix: string;
    /** Says "Usage" rather than a unit: a table's rows are each formatted to their own. */
    table_title: string;
    /** Heads the table's date column. */
    date_label: string;
    /** How many days the longest of these bins lasts. */
    longest_days: number;
}

export const TIME_BINS: Record<TimeAggregation, TimeBin> = {
    daily: {
        title_suffix: "per day",
        tick_format: "%Y-%m-%d",
        axis_title: "Date",
        hover_prefix: "",
        table_title: "Usage per day",
        date_label: "Date",
        longest_days: 1,
    },
    weekly: {
        title_suffix: "per week",
        tick_format: "%Y-%m-%d",
        axis_title: "Date",
        hover_prefix: "Week of ",
        table_title: "Usage per week",
        date_label: "Week of",
        longest_days: 7,
    },
    monthly: {
        title_suffix: "per month",
        tick_format: "%Y-%m",
        axis_title: "Month",
        hover_prefix: "Month: ",
        table_title: "Usage per month",
        date_label: "Month",
        longest_days: 31,
    },
    yearly: {
        title_suffix: "per year",
        tick_format: "%Y",
        axis_title: "Year",
        hover_prefix: "Year: ",
        table_title: "Usage per year",
        date_label: "Year",
        longest_days: 366,
    },
};

export function set_url_param(params: URLSearchParams, key: string, value: string, defaultValue: string): void {
    if (value === defaultValue) {
        params.delete(key);
    } else {
        params.set(key, value);
    }
}

export function color_with_alpha(color: string, alpha: number): string {
    const rgba_match = color.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (rgba_match) {
        return `rgba(${rgba_match[1]},${rgba_match[2]},${rgba_match[3]},${alpha})`;
    }
    const hex_match = color.match(/^#([0-9a-fA-F]{6})$/);
    if (hex_match) {
        const r = parseInt(hex_match[1].slice(0, 2), 16);
        const g = parseInt(hex_match[1].slice(2, 4), 16);
        const b = parseInt(hex_match[1].slice(4, 6), 16);
        return `rgba(${r},${g},${b},${alpha})`;
    }
    return color;
}

/** One row of a usage table: what it is keyed by, and its four counts. */
export interface UsageRow {
    /** A date, an asset path or a region, depending on the table. */
    key: string;
    bytes: number;
    requests: number;
    downloads: number;
    views: number;
}

/**
 * Parses the layout `by_day.tsv`, `by_asset.tsv` and `by_region.tsv` share: a
 * key, bytes, requests, downloads and views.  Returns no rows for a table with
 * no data.  A missing count is 0 and a malformed one NaN; what to make of
 * either an empty table or a NaN is left to the caller.
 */
export function parse_usage_tsv(text: string): UsageRow[] {
    return text
        .split("\n")
        .filter((row) => row.trim() !== "")
        .slice(1)
        .map((row) => row.split("\t"))
        .map((cells) => ({
            key: cells[0],
            bytes: parseInt(cells[1], 10),
            requests: parseInt(cells[2] || "0", 10),
            downloads: parseInt(cells[3] || "0", 10),
            views: parseInt(cells[4] || "0", 10),
        }));
}

export function parse_by_day_tsv(text: string): { dates: string[]; bytes: number[]; requests: number[]; downloads: number[]; views: number[] } {
    const rows = parse_usage_tsv(text);
    if (rows.length === 0) throw new Error("TSV file does not contain enough data.");
    return {
        dates: rows.map((row) => row.key),
        bytes: rows.map((row) => row.bytes),
        requests: rows.map((row) => row.requests),
        downloads: rows.map((row) => row.downloads),
        views: rows.map((row) => row.views),
    };
}

/** Every day from `first` to `last`, both included, as "YYYY-MM-DD" in UTC. */
export function days_between(first: Date, last: Date): string[] {
    const days: string[] = [];
    for (let day = new Date(first); day <= last; day.setUTCDate(day.getUTCDate() + 1)) {
        days.push(day.toISOString().slice(0, 10));
    }
    return days;
}

export function parse_by_asset_type_per_week_tsv(text: string): { dates: string[]; asset_types: string[]; series_map: Map<string, number[]> } {
    const rows = text.split("\n").filter((row) => row.trim() !== "");
    if (rows.length < 2) throw new Error("TSV file does not contain enough data.");
    const headers = rows[0].split("\t");
    const asset_types = headers.slice(1);
    const data_rows = rows.slice(1).map((row) => row.split("\t"));
    const dates = data_rows.map((row) => row[0]);
    const series_map = new Map<string, number[]>();
    asset_types.forEach((type, col_idx) => {
        series_map.set(type, data_rows.map((row) => parseInt(row[col_idx + 1], 10) || 0));
    });
    return { dates, asset_types, series_map };
}

export function aggregate_by_timebin(dates: string[], values: number[], aggregation: TimeAggregation): { dates: string[]; values: number[] } {
    if (aggregation === "daily") {
        return { dates, values };
    }

    const bin_map = new Map<string, number>();
    dates.forEach((date_str, i) => {
        const date = new Date(date_str + "T00:00:00Z");
        let bin_key;
        if (aggregation === "weekly") {
            // Find the Monday (ISO week start) for this date
            const day_of_week = date.getUTCDay(); // 0 = Sunday, 1 = Monday, ...
            const days_to_monday = day_of_week === 0 ? -6 : 1 - day_of_week;
            const monday = new Date(date);
            monday.setUTCDate(date.getUTCDate() + days_to_monday);
            bin_key = monday.toISOString().slice(0, 10);
        } else if (aggregation === "monthly") {
            bin_key = date_str.slice(0, 7); // "YYYY-MM"
        } else { // "yearly"
            bin_key = date_str.slice(0, 4); // "YYYY"
        }
        bin_map.set(bin_key, (bin_map.get(bin_key) ?? 0) + values[i]);
    });

    // ISO strings sort lexicographically, so this preserves chronological order
    const sorted_keys = Array.from(bin_map.keys()).sort();
    return {
        dates: sorted_keys,
        values: sorted_keys.map((k) => bin_map.get(k) as number),
    };
}

/**
 * Bytes per week that an asset-type breakdown leaves unaccounted for: for each
 * of `week_starts` (the Mondays the breakdown is reported on), the whole-archive
 * total for that week less the `accounted_bytes` the breakdown attributes to it.
 * Weeks the daily series says nothing about, and any week whose parts already
 * exceed the total, contribute nothing rather than a negative remainder.
 *
 * The difference has to be taken here, on the breakdown's own week grid, and
 * binned to the display aggregation only afterwards.  Differencing binned series
 * instead would weigh a month (or year) of daily totals against whichever whole
 * weeks happen to begin inside it, and report the days on either side of that
 * seam as unaccounted-for bytes.
 */
export function undetermined_bytes_per_week(
    week_starts: string[],
    accounted_bytes: number[],
    daily_dates: string[],
    daily_bytes: number[],
): number[] {
    const weekly = aggregate_by_timebin(daily_dates, daily_bytes, "weekly");
    const total_by_week = new Map(weekly.dates.map((date, i) => [date, weekly.values[i]]));
    return week_starts.map((week, i) =>
        Math.max(0, (total_by_week.get(week) ?? 0) - (accounted_bytes[i] ?? 0))
    );
}

/** The units of bytes, each 1000 (or, for the binary ones, 1024) times the one before. */
export const DECIMAL_BYTE_UNITS = ["Bytes", "KB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB"];
export const BINARY_BYTE_UNITS = ["Bytes", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB", "ZiB", "YiB"];

export function format_bytes(bytes: number, decimals = 2, use_binary = false): string {
    if (bytes === 0) return "0 Bytes";

    const k = use_binary ? 1024 : 1000;
    const sizes = use_binary ? BINARY_BYTE_UNITS : DECIMAL_BYTE_UNITS;
    const i = Math.floor(Math.log(bytes) / Math.log(k));

    const reduced = parseFloat((bytes / Math.pow(k, i)).toFixed(decimals));

    return `${reduced} ${sizes[i]}`;
}

/**
 * Dandisets whose recorded usage comes overwhelmingly from automated testing
 * of the archive rather than from research use, and which therefore dominate
 * (and distort) the per-Dandiset metrics.  The per-Dandiset table can be told
 * to leave them out.
 */
export const TESTING_DANDISET_IDS = [
    "000025",
    "000027",
    "000029",
    "000064",
    "000068",
    "000126",
    "000144",
    "000299",
    "000411",
    "000470",
    "000544",
    "000717",
    "000719",
    "000937",
    "001083",
];

/**
 * Returns `rows` without the testing Dandisets when `exclude` is true, and
 * unchanged (the same array) when it is false.
 */
export function exclude_testing_dandisets<T extends { raw_id: string }>(rows: T[], exclude: boolean): T[] {
    return exclude ? rows.filter((row) => !TESTING_DANDISET_IDS.includes(row.raw_id)) : rows;
}

/**
 * Divides one metric by another to produce a "scaled" (per-unit) metric, for
 * example bytes sent per byte stored or views per asset.  Returns NaN whenever
 * the ratio would be meaningless — a missing or non-finite operand, or a
 * denominator of zero — so callers can render it as "no data" rather than as
 * Infinity or a misleading zero.
 */
export function scaled_metric(numerator: number | undefined, denominator: number | undefined): number {
    if (typeof numerator !== "number" || typeof denominator !== "number") return NaN;
    if (!isFinite(numerator) || !isFinite(denominator) || denominator <= 0) return NaN;
    return numerator / denominator;
}

/**
 * Formats a scaled (per-unit) metric for display in a table cell.  Precision
 * follows magnitude, since these ratios span many orders of magnitude in
 * practice: values of 100 or more are rounded to whole numbers with thousands
 * separators, values of at least 1 keep two decimals, and values below 1 keep
 * two significant digits.  Non-finite values (produced by `scaled_metric` when
 * the ratio is undefined) render as "--".
 */
export function format_ratio(value: number): string {
    if (typeof value !== "number" || !isFinite(value)) return "--";
    const magnitude = Math.abs(value);
    if (magnitude >= 100) return value.toLocaleString(undefined, { maximumFractionDigits: 0 });
    if (magnitude >= 1) return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
    return value.toLocaleString(undefined, { maximumSignificantDigits: 2 });
}

// ── Plot metrics ─────────────────────────────────────────────────────────────

/**
 * The raw usage metrics a plot can be drawn in.  Every selection and every
 * section carries all three, and this is the order the per-asset table lists
 * them in, so it doubles as the metric order offered for a single Dandiset.
 */
export const RAW_PLOT_METRICS = ["bytes", "views", "downloads"] as const;
export type RawPlotMetric = (typeof RAW_PLOT_METRICS)[number];

/**
 * The metrics normalized by how much content a Dandiset holds.  They can only
 * be plotted per Dandiset (the archive-wide selection), the only case whose
 * bars have a known asset count and stored size to divide by.
 */
export const SCALED_PLOT_METRICS = ["views_per_asset", "downloads_per_asset", "bytes_per_size"] as const;
export type ScaledPlotMetric = (typeof SCALED_PLOT_METRICS)[number];

/** Whether a metric is one of the scaled ones. */
export function is_scaled_metric(metric: Metric): metric is ScaledPlotMetric {
    return (SCALED_PLOT_METRICS as readonly Metric[]).includes(metric);
}

/** Any metric a plot can be drawn in. */
export type PlotMetric = RawPlotMetric | ScaledPlotMetric;
/** The four counts every usage table carries.  Requests are listed but never plotted. */
export type UsageMetric = RawPlotMetric | "requests";
export type Metric = PlotMetric | UsageMetric;

/**
 * Display labels for every metric that can appear in a plot, whether as the
 * plotted quantity or as a line of hover text.
 */
export const METRIC_LABELS: Record<Metric, string> = {
    bytes: "Bytes",
    views: "Views",
    downloads: "Downloads",
    requests: "Requests",
    views_per_asset: "Views / Asset",
    downloads_per_asset: "Downloads / Asset",
    bytes_per_size: "Bytes / Size",
};

/**
 * The order the archive-wide (per-Dandiset) metric selector lists its metrics
 * in, mirroring the column order of the per-Dandiset table beside it: each
 * scaled rate ahead of the totals it is derived from, closing on bytes.  Keep
 * this in step with that table's columns (see load_dandiset_histogram).
 */
export const PER_DANDISET_METRIC_ORDER: readonly PlotMetric[] = [
    "views_per_asset",
    "downloads_per_asset",
    "views",
    "downloads",
    "bytes_per_size",
    "bytes",
];

/**
 * The metrics the histogram offers for a selection, in the order its dropdown
 * lists them: the per-Dandiset order for the archive-wide selection, and the
 * raw metrics alone for a single Dandiset, whose bars are assets and so have
 * no asset count or stored size to be scaled by.
 */
export function histogram_metrics_for(is_archive: boolean): readonly PlotMetric[] {
    return is_archive ? PER_DANDISET_METRIC_ORDER : RAW_PLOT_METRICS;
}

/**
 * The metric a histogram is drawn in when the URL says nothing: the first entry
 * of the dropdown for that selection — "Views / Asset" per Dandiset, which
 * compares Dandisets of very different sizes on equal terms, and "Bytes" per
 * asset.
 */
export function default_histogram_metric(is_archive: boolean): PlotMetric {
    return histogram_metrics_for(is_archive)[0];
}

/**
 * Formats one value of `metric` in that metric's own units: bytes with a byte
 * suffix, the scaled metrics as ratios, and the raw counts with thousands
 * separators (or "--" when the count is missing).
 */
export function format_metric_value(metric: Metric, value: number, use_binary = false): string {
    if (metric === "bytes") return format_bytes(value, 2, use_binary);
    if (is_scaled_metric(metric)) return format_ratio(value);
    return isFinite(value) ? value.toLocaleString() : "--";
}

/**
 * Names the unit a plot drawn in `metric` is effectively in, for use in its
 * title: for bytes, the byte unit the largest plotted value calls for (e.g.
 * "TB"); for every other metric, the metric's own label (e.g. "Views").
 *
 * A scaled metric spells its ratio out — "Views per Asset" rather than the
 * "Views / Asset" of the dropdown and the table heading — since a title reads
 * as a phrase ("Views per Asset per Dandiset") rather than as a column label.
 */
export function metric_unit_label(metric: PlotMetric, peak_value: number, use_binary = false): string {
    if (metric === "bytes") return bytes_unit(peak_value, use_binary);
    return METRIC_LABELS[metric].replace(" / ", " per ");
}

/**
 * Titles that replace the "<unit> per <subject>" pattern outright, for a metric
 * whose ratio does not survive being spelled out — "Bytes per Size per
 * Dandiset" says little about what is being divided by what.  Only the
 * archive-wide (per-Dandiset) histogram can plot the metrics covered here, so
 * the wording names the Dandiset itself.
 */
const METRIC_PLOT_TITLE_OVERRIDES: Partial<Record<PlotMetric, string>> = {
    bytes_per_size: "Bytes transferred relative to total size of Dandiset",
};

/**
 * Builds a histogram's title: the unit the y-axis is effectively in, followed
 * by what one bar stands for — "PB per Dandiset", "Views per Asset per
 * Dandiset", "TB per asset" — unless the metric names a title of its own.
 */
export function histogram_plot_title(metric: PlotMetric, peak_value: number, subject: string, use_binary = false): string {
    return (
        METRIC_PLOT_TITLE_OVERRIDES[metric] ??
        `${metric_unit_label(metric, peak_value, use_binary)} per ${subject}`
    );
}

/**
 * Returns just the unit `format_bytes` would use for `bytes` (e.g. "TB", or
 * "TiB" in binary mode), without the numeric part.  Used to name the unit a
 * plot's y-axis is effectively in.  Non-positive and non-finite inputs fall
 * back to "Bytes"; very large inputs clamp to the largest known unit.
 */
export function bytes_unit(bytes: number, use_binary = false): string {
    const k = use_binary ? 1024 : 1000;
    const sizes = use_binary ? BINARY_BYTE_UNITS : DECIMAL_BYTE_UNITS;
    if (!isFinite(bytes) || bytes <= 0) return sizes[0];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
    return sizes[i];
}
