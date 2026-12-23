import { local_suite } from "./playwright.base.js";

/**
 * Screenshot-comparison suite.  Separate from the Chromatic config because the
 * two answer different questions: Chromatic diffs an archived DOM in its own
 * service, this one diffs pixels the browser painted against PNGs committed
 * beside the tests, which is the only way to hold a WebGL canvas to account.
 */
export default local_suite("../tests/visual", "../playwright-report-visual");
