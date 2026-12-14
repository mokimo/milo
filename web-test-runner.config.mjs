import { defaultReporter, summaryReporter } from '@web/test-runner';
import { playwrightLauncher } from '@web/test-runner-playwright';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const GITHUB_ACTIONS = process.env.GITHUB_ACTIONS === 'true';

function customReporter() {
  return {
    async reportTestFileResults({ logger, sessionsForTestFile }) {
      sessionsForTestFile.forEach((session) => {
        session.testResults?.tests?.forEach((test) => {
          if (!test.passed && !test.skipped) {
            logger.log(test);
          }
        });
      });
    },
  };
}
// WTR_TIMINGS=<file> records how long each test file takes, used to balance CI shards.
function timingsReporter(file) {
  const started = new Map();
  const timings = {};
  return {
    plugin: {
      name: 'test-file-timings',
      serve({ URL: url }) {
        const id = url.searchParams.get('wtr-session-id');
        if (id && !started.has(id)) started.set(id, Date.now());
      },
    },
    reporter: {
      reportTestFileResults({ sessionsForTestFile, testFile }) {
        const start = Math.min(...sessionsForTestFile.map((s) => started.get(s.id) ?? Date.now()));
        timings[testFile.replace(`${process.cwd()}/`, '')] = Date.now() - start;
      },
      stop() { writeFileSync(file, `${JSON.stringify(timings, null, 1)}\n`); },
    },
  };
}
// WTR_SHARD=<i>/<n> runs one CI shard. Files are spread by their recorded duration
// (test/wtr-timings.json, longest first onto the least-loaded shard); unknown files count 1s.
function shardFiles(shard) {
  const [index, total] = shard.split('/').map(Number);
  const all = [];
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) walk(path);
    else if (/\.test\.(js|html)$/.test(e.name)) all.push(path);
  });
  walk('test');
  const timingsFile = 'test/wtr-timings.json';
  const known = existsSync(timingsFile) ? JSON.parse(readFileSync(timingsFile, 'utf8')) : {};
  const cost = (f) => known[f] ?? 1000;
  const load = Array(total).fill(0);
  const files = Array.from({ length: total }, () => []);
  all.sort((a, b) => cost(b) - cost(a) || a.localeCompare(b)).forEach((f) => {
    const i = load.indexOf(Math.min(...load));
    load[i] += cost(f);
    files[i].push(f);
  });
  return files[index - 1];
}

const CHANNEL = process.env.WTR_CHANNEL;
const timings = process.env.WTR_TIMINGS ? timingsReporter(process.env.WTR_TIMINGS) : null;

export default {
  playwright: true,
  ...(process.env.WTR_SHARD ? { files: shardFiles(process.env.WTR_SHARD) } : {}),
  browsers: [
    playwrightLauncher({
      product: 'chromium',
      // WTR_CHANNEL=chrome uses the runner's preinstalled Chrome: no browser download
      launchOptions: { headless: true, ...(CHANNEL ? { channel: CHANNEL } : {}) },
    }),
  ],
  coverageConfig: {
    include: [
      '**/libs/**',
      '**/tools/**',
      '**/build/**',
    ],
    exclude: [
      '**/mocks/**',
      '**/node_modules/**',
      '**/test/**',
      '**/deps/**',
      '**/imslib/imslib.min.js',
      '**/features/spectrum-web-components/**',
      // TODO: folders below need to have tests written for 100% coverage
      '**/ui/controls/**',
      '**/blocks/library-config/**',
      '**/hooks/**',
      '**/special/tacocat/**',
      '**/libs/martech/martech.js', // ticket to add unit test: https://jira.corp.adobe.com/browse/MWPW-145975
      '**/blocks/bulk-publish/**', // this block is not in use
    ],
  },
  testFramework: { config: { retries: GITHUB_ACTIONS ? 1 : 0 } },
  testsFinishTimeout: 130000,
  plugins: timings ? [timings.plugin] : [],
  reporters: [
    defaultReporter({ reportTestResults: true, reportTestProgress: true }),
    customReporter(),
    ...(timings ? [timings.reporter] : []),
  ],
  testRunnerHtml: (testFramework) => `
    <html>
      <head>
        <script type="importmap">
          {
            "imports": {
              "https://www.adobe.com/mas/libs/": "/node_modules/@adobecom/mas-platform/web-components/dist/",
              "https://main--mas--adobecom.aem.live/web-components/dist/": "/node_modules/@adobecom/mas-platform/web-components/dist/"
            }
          }
        </script>
        <link rel="icon" href="/libs/img/favicons/favicon.ico" size="any">
        <script type='module'>
          const oldFetch = window.fetch;
          window.fetch = async (resource, options) => {
            if (!resource.startsWith('/') && !resource.startsWith('http://localhost')) {
              console.error(
                '** fetch request for an external resource is disallowed in unit tests, please find a way to mock! https://github.com/orgs/adobecom/discussions/814#discussioncomment-6060759 provides guidance on how to fix the issue.',
                resource
              );
            }
            return oldFetch.call(window, resource, options);
          };

          const oldXHROpen = XMLHttpRequest.prototype.open;
          XMLHttpRequest.prototype.open = function (...args) {
            let [method, url, asyn] = args;
            if (!url.startsWith('/') && !url.startsWith('http://localhost')) {
              console.error(
                '** XMLHttpRequest request for an external resource is disallowed in unit tests, please find a way to mock! https://github.com/orgs/adobecom/discussions/814#discussioncomment-6060759 provides guidance on how to fix the issue.',
                url
              );
            }
            return oldXHROpen.apply(this, args);
          };

          const observer = new MutationObserver((mutationsList, observer) => {
            for(let mutation of mutationsList) {
              if (mutation.type === 'childList') {
                for(let node of mutation.addedNodes) {
                  if(node.nodeName === 'SCRIPT' && node.src && !node.src.startsWith('http://localhost')) {
                    console.error(
                      '** An external 3rd script has been added. This is disallowed in unit tests, please find a way to mock! https://github.com/orgs/adobecom/discussions/814#discussioncomment-6060891 provides guidance on how to fix the issue.',
                      node.src
                    );
                  }
                }
              }
            }
          });
          observer.observe(document.head, { childList: true });
        </script>
      </head>
      <body>
        <script type='module' src='${testFramework}'></script>
      </body>
    </html>`,
  // npm run test:file:watch
  // allows to you to run single test file & view the result in a browser.
  // files: ['**/utils.test.js'],
};
