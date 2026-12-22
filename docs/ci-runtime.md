# CI runtime and coverage

`.github/workflows/ci.yml` runs on pull requests to `main` and pushes to `main`. Markdown-only changes skip it. Independent work runs in parallel jobs to shorten push-to-result time; more concurrent runners and repeated service setup cost more total runner minutes. The three longest checks also run in parts, one job each. GitHub limits how many jobs an account runs at once (20 on the Free plan), and a run already starts 16, so a finer split would mostly wait in the queue.

Two other workflows run outside pull requests: `solver-assertions.yml` (scheduled Timefold `FULL_ASSERT`, `NON_INTRUSIVE_FULL_ASSERT` and `PHASE_ASSERT` campaigns) and `maintenance.yml` (weekly image builds, vulnerability scans of the built and the released images, and npm audit; the runbook's ["The weekly image scan"](operations-runbook.md#the-weekly-image-scan) says what to do when one fails).

## Jobs

- `java-javac`: the complete Maven reactor, including the opt-in `campaign-benchmark` module, under javac.
- `java-nullability`: the same reactor under ECJ with the strict nullability settings (`-Pnullability`, reading `.settings/org.eclipse.jdt.core.prefs`).
- `portal-checks`: Prisma generation, lint, typecheck, unit tests and production build of `web/`, plus the host conformance kit's typecheck and unit tests.
- `portal-image`: builds `web/Dockerfile` and runs it as Compose does against a throwaway Postgres (`infra/check-web-image.sh`): the migrations, the client list, the client setup, the overnight worker, the portal's pages and the stop signal.
- `infrastructure-evidence`: actionlint and ShellCheck on the workflows, Compose configuration and the experiment and campaign toolkit tests. The field evidence, generated reports and Timefold audit live in the local `research/` folder and are checked there, not in CI. Java 25 is required by the real-JVM lifecycle fixture.
- `integration-core`: three parts, each with its own PostgreSQL services. Every part migrates and seeds `waterflex_test` and starts the fixture routing service and the scheduler. A check's step names its part (`if: matrix.part == ...`):
  - `contracts`: the schema and client boundary checks, the scheduler's database tests, booking location, the host conformance kit and the API load tool.
  - `public-api`: booking, dispatch, repair, schedule placement, two clients in one metro, depot and assignment changes, cancellation and road geometry, and fake data.
  - `portal`: depot pin setup, client solver settings, client snapshot, portal overnight optimization, live change triggers, shared address matching, technician home pin, the satellite tile relay and the sequential booking test runner.
- `api-compatibility`: compares `docs/api/openapi-v1.yaml` with the base branch's (`infra/openapi_compat.py`, oasdiff) and fails on a breaking change or an API change without a higher version.
- `vm-stack`: starts the sandbox stack and checks it through `scheduler-proxy` over HTTPS (`infra/check-vm-stack.sh`), in two parts. Both build the scheduler's image from the tree and pull the patched nginx, Postgres and Prometheus images that `images.yml` published; when the tree changes `infra/images`, those are not published yet and are built too, which adds about four minutes.
  - `proxy`: users and capabilities, Prometheus, TLS and HTTP/2, the JSON refusals and the conformance kit.
  - `failover`: a hung booking replica and the 503 with no replica.
- `browser-regressions`: Playwright Chromium against an isolated schema, in five parts by area of the portal (`schedule`, `work-orders`, `customers`, `optimize-recurring` and `other`), each with its own database. `web/lib/browserSegments.ts` lists the specs of each part, and `other` takes every spec it does not list, so a new spec needs no change there. To run one part locally, set `UI_SEGMENT` for `npm run test:ui`. To look for a race that only a slow runner loses, set `UI_CPU_THROTTLE=4` as well, which runs the page's scripts four times slower. The satellite map tests run in `customers`, the shortest part.

**Build and unit** (needs `java-javac`, `java-nullability`, `portal-checks`, `portal-image`, `infrastructure-evidence`, `api-compatibility`) and **Booking and optimizer integration** (needs `integration-core`, `vm-stack`) are aggregate checks. They run with `always()` and succeed only when every dependency's result is `success`, which for a job in parts means every part, so a failure, cancellation or unexpected skip cannot produce a green aggregate. Cancelling the whole workflow can cancel an aggregate too, which is also not success.

`infra/test_ci_workflow_contract.py` pins this structure: it checks the jobs, the aggregates' dependencies, that every integration check runs in exactly one part and that retired jobs and settings stay gone. `web/lib/browserSegments.test.ts` checks that every browser spec runs in exactly one part and that CI runs all of them.

## Secrets

The PostgreSQL service containers of the integration and browser jobs pull from Docker Hub with `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`, so pulls are not rate limited. GitHub gives a workflow run that Dependabot started only the Dependabot secrets, not the repository's Actions secrets. The owner therefore keeps a copy of both under Settings, Secrets and variables, Dependabot. Without them, every Dependabot pull request fails while its service containers start ("Initialize containers"), before any build or test runs, while the same workflow passes on other branches. When the Docker Hub token is rotated, update both copies.

## Browser tests

The specs import `test` and `expect` from `web/tests/portalTest.ts`, and ESLint refuses Playwright's own there. Its `page.goto` and `page.reload` return once React runs the page, not when the server's HTML has arrived, because a click in between is lost. The suite has no retries: a test that passes only on a second try has found a race, in the test or in the portal.

## Measuring runtime

The pre-split baseline (five successful runs on 2026-10-07, job and step timestamps, queue time excluded) is kept locally in `research/evidence/ci-runtime-baseline.json`. When comparing against it, use normal successful runs of equivalent revisions and event types, report queue delay separately from job execution, and name the slowest job. Runner hardware varies between hosted runs.
