import { local_suite } from "./playwright.base.js";

/**
 * The suite whose snapshots go to Chromatic.  It stays with the one project it
 * is given: the viewports each snapshot is taken at are set per test rather
 * than per project, since Chromatic keys an archive by the test's title alone.
 * See tests/chromatic/visual.test.js.
 */
export default local_suite("../tests/chromatic", "../playwright-report-chromatic");
