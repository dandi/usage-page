import { defineConfig, devices } from "@playwright/test";

/**
 * The configuration of a suite that runs in Chromium against the dev server,
 * starting one unless it is already up.  Only the live suite, which visits the
 * deployed site instead, has nothing to take from it.
 *
 * Both paths are relative to the configs directory, where Playwright finds the
 * file that calls this.
 *
 * @param {string} test_dir - Where the suite's tests are.
 * @param {string} report_dir - Where its HTML report is written.
 */
export function local_suite(test_dir, report_dir) {
    return defineConfig({
        testDir: test_dir,
        fullyParallel: true,
        forbidOnly: !!process.env.CI,
        retries: process.env.CI ? 2 : 0,
        workers: process.env.CI ? 1 : undefined,
        reporter: [["html", { outputFolder: report_dir, open: "never" }]],
        use: {
            baseURL: "http://localhost:5173",
            trace: "on-first-retry",
            launchOptions: {
                args: ["--disable-gpu"],
            },
        },
        projects: [
            {
                name: "chromium",
                use: { ...devices["Desktop Chrome"] },
            },
        ],
        webServer: {
            command: "npm run dev",
            url: "http://localhost:5173",
            reuseExistingServer: !process.env.CI,
        },
    });
}
