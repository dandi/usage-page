# Development

## Configuring a fork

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
- in `scripts/build-region-info.mjs`, `COORDINATES_URL`.

## Running the page locally

```bash
npm install
npm run dev
```

To work with a coding agent, also run `apm install --frozen` (APM is the
`apm-cli` package on PyPI). It restores the agent skills described under
"Skills" in [`CLAUDE.md`](../CLAUDE.md).

## Tests

```bash
npm test                   # unit tests (Vitest, in jsdom)
npm run test:coverage      # the same, with a coverage report
npm run test:e2e           # integration tests (Playwright, in Chromium)
npm run test:visual        # screenshot comparison of the map against committed baselines
npm run test:live          # the deployed site, live
```

The unit tests cover the page's entry module (`src/plots.ts`) as well as its
helpers: `tests/unit/plots-harness.ts` loads the page's markup into jsdom,
stands in for Plotly and for the network, and drives the page through its
controls. Coverage from both the unit and the integration tests is reported
to Codecov; to see what the integration tests exercise in the browser, run
`npm run test:e2e:coverage` and then `npm run coverage:integration`.
