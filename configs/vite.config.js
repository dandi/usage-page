import { defineConfig } from "vite";
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));

let gitHash = "unknown";
try {
    gitHash = execSync("git rev-parse --short=8 HEAD").toString().trim();
} catch {
    // Not a git repo or git not available; leave as "unknown"
}

export default defineConfig({
    root: "src",
    publicDir: "configs",
    base: "./",
    build: {
        outDir: "../dist",
        emptyOutDir: true,
        // In kB, and just above what the one bundle comes to, nearly all of it
        // Plotly.  At the default of 500 every build would print a notice, and
        // the weekly workflow mails about any it finds.
        chunkSizeWarningLimit: 5000,
    },
    define: {
        __APP_VERSION__: JSON.stringify(version),
        __GIT_HASH__: JSON.stringify(gitHash),
    },
});
