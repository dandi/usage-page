/**
 * What the plots hand Plotly: how their traces are drawn, their axes and the
 * over-time plot's layout.  Everything here is pure, taking the settings it
 * depends on as arguments; reading those, and coloring a layout for the theme,
 * is up to plots.ts.
 */

import type * as Plotly from "plotly.js-dist-min";
import {
    BINARY_BYTE_UNITS,
    bytes_unit,
    color_with_alpha,
    days_between,
    DECIMAL_BYTE_UNITS,
    METRIC_LABELS,
    metric_unit_label,
    TIME_BINS,
    type PlotMetric,
    type RawPlotMetric,
    type TimeAggregation,
} from "./utils.js";

// ── Traces ───────────────────────────────────────────────────────────────────

// The gray of the series holding what the named ones of a grouping leave over.
export const REMAINDER_COLOR = "rgba(150,150,150,0.7)";

/**
 * How one series of a grouped over-time plot is drawn: as bars, or as lines
 * that are either stacked or each filled down to zero, in its color at
 * `fill_alpha`.
 */
export function grouped_trace_style(color: string, fill_alpha: number, line_plot: boolean, stacked: boolean) {
    if (!line_plot) return { type: "bar", marker: { color } };
    return {
        type: "scatter", mode: "lines", line: { color },
        ...(stacked ? { stackgroup: "one" } : { fill: "tozeroy", fillcolor: color_with_alpha(color, fill_alpha) }),
    };
}

/** How the only series of a plot is drawn: as bars, or as a line filled down to zero. */
export function single_trace_style(color: string, line_plot: boolean) {
    return line_plot
        ? { type: "scatter", mode: "lines", line: { color }, fill: "tozeroy", fillcolor: color_with_alpha(color, 0.2) }
        : { type: "bar", marker: { color } };
}

/**
 * Returns the largest value the y-axis has to accommodate, which sets the unit
 * the plot is effectively drawn in: the per-x stacked total when traces are
 * stacked on top of one another, otherwise the largest single trace value.
 */
export function peak_plotted_value(traces: Array<{ x: unknown; y: unknown }>, stacked: boolean): number {
    const series = traces.map((t) => ({ x: t.x as string[], y: t.y as number[] }));
    if (series.length === 0) return 0;
    if (!stacked) {
        return series.reduce((max, s) => s.y.reduce((m, v) => (v > m ? v : m), max), 0);
    }
    const totals = new Map<string, number>();
    series.forEach((s) => s.x.forEach((x, i) => totals.set(x, (totals.get(x) ?? 0) + (s.y[i] || 0))));
    return Array.from(totals.values()).reduce((m, v) => (v > m ? v : m), 0);
}

// ── Axes ─────────────────────────────────────────────────────────────────────

/**
 * What a log scale of bytes is marked with: KB to PB, or KiB to PiB in binary
 * units, each with the bytes it holds and the power of ten those are, which is
 * what the maps' colors go by.
 */
export function byte_marks(binary: boolean): Array<{ unit: string; bytes: number; exponent: number }> {
    const [units, step] = binary ? [BINARY_BYTE_UNITS, 1024] : [DECIMAL_BYTE_UNITS, 1000];
    return units.slice(1, 6).map((unit, i) => {
        const bytes = step ** (i + 1);
        return { unit, bytes, exponent: Math.log10(bytes) };
    });
}

/**
 * The ticks of a legend of bytes on a log scale, for the powers of ten in
 * `values`: the units within a power of ten of them, or, where that leaves
 * fewer than two, the ends of their range.  None at all without values.
 */
export function byte_colorbar_ticks(values: number[], binary: boolean): { values: number[]; labels: string[] } | null {
    if (values.length === 0) return null;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const marks = byte_marks(binary);
    let ticks = marks.map(({ exponent }) => exponent).filter((tick) => tick >= min - 1 && tick <= max + 1);
    if (ticks.length < 2) {
        const low = Math.floor(min);
        const high = Math.ceil(max);
        ticks = low === high ? [low, low + 1] : [low, high];
    }
    const label = (tick: number) => {
        const named = marks.find(({ exponent }) => exponent === tick);
        return named ? `1 ${named.unit}` : `10^${tick}`;
    };
    return { values: ticks, labels: ticks.map(label) };
}

/** What decides how a plot's values are written along its y-axis. */
export interface ValueSettings {
    metric: PlotMetric;
    /** The largest plotted value, which the unit follows from. */
    peak_value: number;
    log_scale: boolean;
    binary: boolean;
}

/**
 * The unit to count a plot in ourselves, or null to leave that to Plotly.  The
 * prefixes Plotly writes are decimal, so for binary ones it is handed the
 * values already counted in the unit the title names.  A log scale can do
 * without, its ticks being named one by one.
 */
function binary_unit({ metric, peak_value, log_scale, binary }: ValueSettings): { suffix: string; bytes: number } | null {
    if (metric !== "bytes" || !binary || log_scale) return null;
    const unit = bytes_unit(peak_value, true);
    return { suffix: unit === "Bytes" ? "B" : unit, bytes: 1024 ** BINARY_BYTE_UNITS.indexOf(unit) };
}

/** `traces` with their values in the unit that `metric_yaxis` labels them in. */
export function traces_in_axis_unit<T extends { y: number[] }>(traces: T[], settings: ValueSettings): T[] {
    const unit = binary_unit(settings);
    return unit ? traces.map((trace) => ({ ...trace, y: trace.y.map((value) => value / unit.bytes) })) : traces;
}

/**
 * Builds the y-axis options for a plot of values such as `settings` describes:
 * byte plots get the unit as a tick suffix, and ticks named by unit on a log
 * scale; every other metric is a plain count or ratio.
 */
export function metric_yaxis(settings: ValueSettings, tickformat = "~s"): Partial<Plotly.LayoutAxis> {
    const { metric, log_scale, binary } = settings;
    const is_bytes = metric === "bytes";
    const unit = binary_unit(settings);
    const marks = log_scale && is_bytes ? byte_marks(binary) : undefined;
    return {
        type: log_scale ? "log" : "linear",
        tickformat: log_scale || unit ? "" : tickformat,
        // Otherwise a small part of a unit would read "100μPiB"
        ...(unit && { exponentformat: "none" }),
        ticksuffix: unit?.suffix ?? (is_bytes && !log_scale ? "B" : ""),
        tickvals: marks?.map(({ bytes }) => bytes),
        ticktext: marks?.map(({ unit }) => unit),
    } as Partial<Plotly.LayoutAxis>;
}

// ── The over-time plot ───────────────────────────────────────────────────────

/**
 * Builds the over-time plot's title, naming the unit the y-axis is effectively
 * in (e.g. "TB per day", or "Views per day" when views are plotted) rather than
 * the generic "Usage".  `peak_value` is the largest plotted value, which
 * determines that unit for the byte metric.
 */
export function over_time_title(
    metric: RawPlotMetric,
    aggregation: TimeAggregation,
    peak_value: number,
    binary: boolean,
): string {
    return `${metric_unit_label(metric, peak_value, binary)} ${TIME_BINS[aggregation].title_suffix}`;
}

const OVER_TIME_YAXIS_TITLES: Record<RawPlotMetric, string> = {
    bytes:     "Data transferred",
    views:     "Streaming views",
    downloads: "Download counts",
};

/**
 * The stretches of the x-axis to leave out so that `dates`, the keys of the
 * bins there is data for, stand side by side: every day that starts none of
 * them.  Null for yearly bins, which leave no gaps to close.
 */
export function missing_day_rangebreaks(dates: string[], aggregation: TimeAggregation): Array<{ values: string[] }> | null {
    if (dates.length === 0 || aggregation === "yearly") return null;

    // A month's key is "YYYY-MM"; the others are already days
    const bin_starts = aggregation === "monthly" ? dates.map((date) => `${date}-01`) : dates;
    const times = bin_starts.map((date) => new Date(`${date}T00:00:00Z`).getTime());
    const first = new Date(Math.min(...times));
    const last = new Date(Math.max(...times));

    let days: string[];
    if (aggregation === "daily") {
        // Steps in the visitor's local time, unlike the others
        days = [];
        for (let day = new Date(first); day <= last; day.setDate(day.getDate() + 1)) {
            days.push(day.toISOString().slice(0, 10));
        }
    } else {
        if (aggregation === "weekly") {
            // To the end of the last week (Sunday)
            last.setUTCDate(last.getUTCDate() + 6);
        } else {
            // To the last day of the final month
            last.setUTCMonth(last.getUTCMonth() + 1);
            last.setUTCDate(0);
        }
        days = days_between(first, last);
    }

    const with_data = new Set(bin_starts);
    return [{ values: days.filter((day) => !with_data.has(day)) }];
}

/**
 * What to label on the x-axis of a plot of six bins or fewer, gaps included:
 * the bins there is data for.  Plotly looks for at least five labels whatever
 * there is to label, so with so few bins some would fall in between, reading
 * "2025.6" on a yearly axis and repeating a month on a monthly one.  Undefined
 * for a longer plot, which Plotly labels well by itself.
 */
function few_bins_to_label(dates: string[], aggregation: TimeAggregation): string[] | undefined {
    const days = (Date.parse(dates[dates.length - 1]) - Date.parse(dates[0])) / 86_400_000;
    return days <= 5 * TIME_BINS[aggregation].longest_days ? dates : undefined;
}

/** The settings the over-time plot's layout depends on. */
export interface OverTimeSettings {
    metric: RawPlotMetric;
    aggregation: TimeAggregation;
    cumulative: boolean;
    log_scale: boolean;
    binary: boolean;
}

/**
 * The layout the single-series and grouped over-time plots share.
 * `peak_value` is the largest plotted value; it names the unit in the title
 * (see over_time_title).
 */
export function over_time_layout(
    dates: string[],
    peak_value: number,
    { metric, aggregation, cumulative, log_scale, binary }: OverTimeSettings,
): Partial<Plotly.Layout> {
    // A cumulative plot is continuous, so the gaps between its bins are closed
    const rangebreaks = cumulative ? missing_day_rangebreaks(dates, aggregation) : null;
    return {
        bargap: 0,
        title: {
            text: cumulative
                ? `Total ${metric === "bytes" ? "data transferred" : METRIC_LABELS[metric].toLowerCase()} to date`
                : over_time_title(metric, aggregation, peak_value, binary),
            font: { size: 24 }
        },
        xaxis: {
            automargin: true,
            title: { text: TIME_BINS[aggregation].axis_title, standoff: 12 },
            tickformat: TIME_BINS[aggregation].tick_format,
            tickvals: few_bins_to_label(dates, aggregation),
            ...(rangebreaks && { rangebreaks }),
        },
        yaxis: {
            ...metric_yaxis({ metric, peak_value, log_scale, binary }, "s"),
            automargin: true,
            title: {
                // A log axis is easy to misread as a linear one, its ticks
                // aside, so the title says so.
                text: OVER_TIME_YAXIS_TITLES[metric] + (log_scale ? " (log scale)" : ""),
                standoff: 12,
            },
        },
    };
}
