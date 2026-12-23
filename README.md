<div align="center">
  <picture>
    <img alt="DANDI usage logo" src="src/assets/dandi-usage-logo.svg" width="200">
  </picture>

  <h1 align="center">DANDI usage webpage (source)</h1>

  <p align="center">
    <a href="https://github.com/dandi/usage-page/actions/workflows/daily-tests.yml"><img src="https://github.com/dandi/usage-page/actions/workflows/daily-tests.yml/badge.svg" alt="Daily tests"></a>
    <a href="https://codecov.io/github/dandi/usage-page"><img src="https://codecov.io/github/dandi/usage-page/coverage.svg?branch=main" alt="codecov"></a>
    <a href="https://github.com/dandi/usage-page/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-yellow.svg" alt="License: MIT"></a>
    <a href="https://github.com/dandi/usage-page/releases"><img src="https://img.shields.io/github/v/release/dandi/usage-page" alt="GitHub release"></a>
    <a href="https://doi.org/10.5281/zenodo.20031137"><img src="https://img.shields.io/badge/DOI-10.5281%2Fzenodo.20031137-blue" alt="DOI"></a>
  </p>
  <p align="center">
    <a href="https://www.chromatic.com"><img src="https://img.shields.io/badge/Chromatic-FC521F?logo=chromatic&logoColor=white" alt="Chromatic"></a>
    <a href="https://storybook.js.org"><img src="https://img.shields.io/badge/Storybook-FF4785?logo=storybook&logoColor=white" alt="Storybook"></a>
    <a href="https://playwright.dev"><img src="https://img.shields.io/badge/Playwright-2d2d2d?style=flat&logo=playwright&logoColor=2EAD33" alt="Playwright"></a>
  </p>
  <p align="center">
    <a href="https://github.com/prettier/prettier"><img src="https://img.shields.io/badge/code_style-prettier-ff69b4.svg?style=flat" alt="code style: prettier"></a>
  </p>
</div>

Visualizations of data usage across the archive.

Main webpage: https://usage.dandiarchive.org

## Configuration

When deploying a fork that points at a different data repository, update the
`BASE_URL` constant in `src/plots.ts`:

```js
const BASE_URL = "https://raw.githubusercontent.com/myorg/myrepo/main";
```

A fork for a different archive also has to change:

- in `src/plots.ts`, the addresses of the per-Dandiset titles, asset counts and
  sizes (`DANDISET_ID_TO_TITLE_URL`, `DANDISET_ID_TO_NUMBER_OF_ASSETS_URL`,
  `DANDISET_ID_TO_TOTAL_SIZE_URL`) and of the archive's landing pages
  (`DANDI_ARCHIVE_DANDISET_URL`);
- in `src/index.html`, the links to the source data repository;
- in `src/scripts/build-region-info.mjs`, `COORDINATES_URL`.

## Development

```bash
npm install
npm run dev
```

### Tests

```bash
npm test                   # unit tests (Vitest, in jsdom)
npm run test:coverage      # the same, with a coverage report
npm run test:e2e           # integration tests (Playwright, in Chromium)
npm run test:visual        # screenshot comparison of the map against committed baselines
npx playwright test --config configs/playwright.live.config.js   # the deployed site, live
```

The unit tests cover the page's entry module (`src/plots.ts`) as well as its
helpers: `tests/unit/plots-harness.ts` loads the page's markup into jsdom,
stands in for Plotly and for the network, and drives the page through its
controls. Coverage from both the unit and the integration tests is reported
to Codecov; to see what the integration tests exercise in the browser, run
`npm run test:e2e:coverage` and then `npm run coverage:integration`.

## Documentation

- [Region codes](docs/README.md) — how the geographic section reads the ISO
  3166 codes of `by_region.tsv`, and how to regenerate the table it reads them
  with.
