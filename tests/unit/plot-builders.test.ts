import { describe, expect, it } from "vitest";
import {
    byte_colorbar_ticks,
    grouped_trace_style,
    metric_yaxis,
    missing_day_rangebreaks,
    over_time_layout,
    peak_plotted_value,
    traces_in_axis_unit,
    single_trace_style,
} from "../../src/plot-builders.js";

describe("trace styles", () => {
    const color = "rgba(1,2,3,0.7)";

    it("draws bars unless lines are asked for", () => {
        expect(grouped_trace_style(color, 0.2, false, true)).toEqual({ type: "bar", marker: { color } });
        expect(single_trace_style(color, false)).toEqual({ type: "bar", marker: { color } });
    });

    it("stacks grouped lines, or fills each down to zero", () => {
        const line = { type: "scatter", mode: "lines", line: { color } };
        const filled = { ...line, fill: "tozeroy", fillcolor: "rgba(1,2,3,0.2)" };
        expect(grouped_trace_style(color, 0.2, true, true)).toEqual({ ...line, stackgroup: "one" });
        expect(grouped_trace_style(color, 0.2, true, false)).toEqual(filled);
        expect(single_trace_style(color, true)).toEqual(filled);
    });
});

describe("peak_plotted_value", () => {
    const traces = [
        { x: ["a", "b"], y: [1, 5] },
        { x: ["b"], y: [3] },
    ];

    it("is the tallest stack, or the largest value where nothing is stacked", () => {
        expect(peak_plotted_value(traces, true)).toBe(8);
        expect(peak_plotted_value(traces, false)).toBe(5);
        expect(peak_plotted_value([], true)).toBe(0);
    });
});

describe("byte_colorbar_ticks", () => {
    it("names the units around the values", () => {
        expect(byte_colorbar_ticks([6.2, 11], false)).toEqual({ values: [6, 9, 12], labels: ["1 MB", "1 GB", "1 TB"] });
    });

    it("names the binary units where those fall instead", () => {
        expect(byte_colorbar_ticks([6.2, 11.5], true)).toEqual({
            values: [2, 3, 4].map((power) => Math.log10(1024 ** power)),
            labels: ["1 MiB", "1 GiB", "1 TiB"],
        });
        expect(byte_colorbar_ticks([9], true)).toEqual({ values: [9, 10], labels: ["10^9", "10^10"] });
    });

    it("marks the ends of a range that holds fewer than two units", () => {
        expect(byte_colorbar_ticks([7.4, 7.6], false)).toEqual({ values: [7, 8], labels: ["10^7", "10^8"] });
        expect(byte_colorbar_ticks([9], false)).toEqual({ values: [9, 10], labels: ["1 GB", "10^10"] });
    });

    it("has none without values", () => {
        expect(byte_colorbar_ticks([], false)).toBeNull();
    });
});

describe("metric_yaxis", () => {
    const settings = { metric: "bytes", peak_value: 3 * 1024 ** 4, log_scale: false, binary: false } as const;
    const traces = [{ x: ["a", "b"], y: [3 * 1024 ** 4, 512 * 1024 ** 3] }, { x: ["a"], y: [0] }];

    it("names the units of bytes on a log scale, and only those", () => {
        expect(metric_yaxis({ ...settings, log_scale: true }).ticktext).toEqual(["KB", "MB", "GB", "TB", "PB"]);
        expect(metric_yaxis({ ...settings, metric: "views", log_scale: true }).ticktext).toBeUndefined();
        expect(metric_yaxis(settings)).toMatchObject({ type: "linear", ticksuffix: "B" });
    });

    it("counts in the binary unit the largest value calls for", () => {
        const binary = { ...settings, binary: true };
        expect(metric_yaxis(binary)).toMatchObject({ type: "linear", tickformat: "", ticksuffix: "TiB" });
        expect(traces_in_axis_unit(traces, binary)).toEqual([{ x: ["a", "b"], y: [3, 0.5] }, { x: ["a"], y: [0] }]);
        // Too few bytes for a prefix, and none at all
        for (const peak_value of [1000, 0]) {
            expect(metric_yaxis({ ...binary, peak_value }).ticksuffix).toBe("B");
            expect(traces_in_axis_unit([{ y: [peak_value] }], { ...binary, peak_value })).toEqual([{ y: [peak_value] }]);
        }
    });

    it("marks the binary units among the bytes on a log scale", () => {
        const binary = { ...settings, log_scale: true, binary: true };
        expect(metric_yaxis(binary)).toMatchObject({
            type: "log",
            ticksuffix: "",
            tickvals: [1024, 1024 ** 2, 1024 ** 3, 1024 ** 4, 1024 ** 5],
            ticktext: ["KiB", "MiB", "GiB", "TiB", "PiB"],
        });
        expect(traces_in_axis_unit(traces, binary)).toBe(traces);
    });

    it("leaves decimal units, and whatever is not bytes, to Plotly", () => {
        const views = { ...settings, metric: "views", binary: true } as const;
        expect(metric_yaxis(views)).toEqual(metric_yaxis({ ...views, binary: false }));
        expect(traces_in_axis_unit(traces, views)).toBe(traces);
        expect(traces_in_axis_unit(traces, settings)).toBe(traces);
    });
});

describe("missing_day_rangebreaks", () => {
    it("lists the days between the bins that start none of them", () => {
        expect(missing_day_rangebreaks(["2024-03-04", "2024-03-07"], "daily")).toEqual([
            { values: ["2024-03-05", "2024-03-06"] },
        ]);
        // To the end of the week, and of the month
        expect(missing_day_rangebreaks(["2024-03-04"], "weekly")![0].values).toHaveLength(6);
        expect(missing_day_rangebreaks(["2024-02"], "monthly")![0].values).toHaveLength(28);
    });

    it("has nothing to close for yearly bins or no bins at all", () => {
        expect(missing_day_rangebreaks(["2023", "2024"], "yearly")).toBeNull();
        expect(missing_day_rangebreaks([], "daily")).toBeNull();
    });
});

describe("over_time_layout", () => {
    const settings = { metric: "bytes", aggregation: "monthly", cumulative: false, log_scale: false, binary: false } as const;

    it("titles the plot by its unit and time bin", () => {
        const layout = over_time_layout(["2024-01"], 2e12, settings);
        expect(layout.title).toMatchObject({ text: "TB per month" });
        expect(layout.xaxis).toMatchObject({ title: { text: "Month" }, tickformat: "%Y-%m" });
        expect(layout.xaxis).not.toHaveProperty("rangebreaks");
    });

    it.each([
        ["daily", ["2024-02-27", "2024-03-03"], ["2024-02-27", "2024-03-04"]],
        ["weekly", ["2024-01-01", "2024-02-05"], ["2024-01-01", "2024-02-12"]],
        // The longest five months there are, and the shortest six
        ["monthly", ["2023-03", "2023-08"], ["2022-09", "2023-03"]],
        ["yearly", ["2020", "2025"], ["2019", "2025"]],
    ] as const)("labels the bins themselves on %s plots of six or fewer", (aggregation, six, seven) => {
        const labeled = (dates: readonly string[]) =>
            over_time_layout([...dates], 9, { ...settings, aggregation }).xaxis!.tickvals;
        expect(labeled([six[0]])).toEqual([six[0]]);
        expect(labeled(six)).toEqual(six);
        expect(labeled(seven)).toBeUndefined();
        expect(labeled([])).toBeUndefined();
    });

    it("says so when it is cumulative and on a log scale", () => {
        const layout = over_time_layout(["2024-01"], 9, { ...settings, metric: "views", cumulative: true, log_scale: true });
        expect(layout.title).toMatchObject({ text: "Total views to date" });
        expect(layout.yaxis).toMatchObject({ title: { text: "Streaming views (log scale)" } });
        expect(layout.xaxis).toHaveProperty("rangebreaks");
    });
});
