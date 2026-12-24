import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
    root: resolve(__dirname, ".."),
    test: {
        environment: "jsdom",
        include: ["tests/unit/**/*.test.{js,ts}"],
        coverage: {
            provider: "v8",
            reporter: ["text", "lcov"],
            include: ["src/**/*.{js,ts}"],
            // A floor for the unit tests' coverage, below which `npm run
            // test:coverage` fails, and CI with it. Set about a point under the
            // figures of the time (99.93% of statements, 98.43% of branches,
            // all functions and lines): raise it as coverage improves, but it
            // is not a target.
            thresholds: { statements: 99, branches: 97, functions: 99, lines: 99 },
        },
    },
});
