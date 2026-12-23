# Engineering standards

Every application in this repo follows these rules unless its spec says otherwise in its **Deviations** section. A spec lists only what differs from here, so this file is the default for every new project, change request and bug fix.

Keywords: **MUST** is required, **SHOULD** is expected unless the spec gives a reason, **MAY** is optional (RFC 2119).

## 1. Documents

| Work | Document | Template | Where it lives |
|---|---|---|---|
| A group of applications (a whole product, e.g. the shop) | System spec | [`templates/PROJECT_SPEC.md`](templates/PROJECT_SPEC.md) | `<product>/SPEC.md`, e.g. [`ecommerce/SPEC.md`](../ecommerce/SPEC.md) |
| New application or service | Project spec | [`templates/PROJECT_SPEC.md`](templates/PROJECT_SPEC.md) | `<app>/SPEC.md` |
| Change to something that runs | Change request (CR) | [`templates/CHANGE_REQUEST.md`](templates/CHANGE_REQUEST.md) | `<app>/docs/cr/CR-<NNN>-<slug>.md` |
| Something that runs wrongly | Bug report | [`templates/BUG_REPORT.md`](templates/BUG_REPORT.md) | `<app>/docs/bugs/BUG-<NNN>-<slug>.md` |
| A choice that is hard to undo | Decision record | inside the spec, section **Decisions** | `<app>/SPEC.md` |

- Numbers count up per application, three digits: `CR-001`, `BUG-001`. They never get reused.
- The pull request title names the document: `assistant-service: CR-003 cache answers (#170)`.
- A spec, CR or bug report is **approved by the owner before code starts**, except a bug at severity S1, which is fixed first and written up after.
- Status flows `Draft → Approved → In progress → Done` (or `Rejected` / `Won't fix`). Update the status in the same PR that finishes the work.
- Documents are written in English, like the rest of the repo, so recruiters and reviewers can read them.

### Size of a change

| Class | Means | Needs |
|---|---|---|
| Small | One service, no API, data or config change | A CR with sections 1–4 and 8 |
| Normal | API, schema, config or dashboard changes | The full CR |
| Large | New service, new data store or new external provider | A project spec, not a CR |

## 2. Code and repo

- One folder per application, with its own `Dockerfile`, `README.md` and `SPEC.md`.
- Each application's README MUST list its routes, environment variables and events.
- Branch from `main`. One PR per CR or bug. Merge to `main` deploys.
- Tests run with the build, and new behaviour comes with a test. A bug fix MUST add a test that fails before the fix.

## 3. Runtime contract (every service)

| Item | Standard |
|---|---|
| Health | `GET /healthz` (process alive) and `GET /readyz` (ready for traffic, dependencies reachable) on the main port |
| Metrics | Prometheus at `GET /metrics` on port **9091** (or `METRICS_PORT`), separate from the main port, never exposed through a Service or Ingress |
| HTTP metrics | `http_requests_total{route,code}` and `http_request_duration_seconds{route}` |
| Logs | One JSON line per event on stdout. Every request is logged with `method`, `path` (no query string, at most 200 characters), `route`, `status` and `ms`. 5xx is logged at `ERROR`, everything else at `INFO` |
| Personal data | Never in logs, metrics labels or prompts sent to a provider that may train on them |
| Config | From environment variables only (12-factor). The service refuses to start when a required variable is missing |
| Secrets | In Kubernetes Secrets, never in git or images. Internal tokens are at least 32 characters |
| Internal calls | `Authorization: Bearer <INTERNAL_TOKEN>` between services. Public traffic only through `web`, `web-admin` or an Ingress |
| Shutdown | Handle SIGTERM: stop taking requests, finish the in-flight ones, then exit within 30 seconds |
| Database | Migrations live in `migrations/` and run when the service starts. Each data store belongs to one service |
| Resources | Every container sets CPU and memory requests and a memory limit. The server is one node with 16 GB, so the spec MUST state its budget |
| DNS | The office router breaks DNS answers over 512 bytes for queries without EDNS. Go services are fine (Go always sends EDNS). Any other runtime (JVM, Node, Python) uses a glibc base image, not Alpine, and its Pod sets `dnsConfig.options: [{name: edns0}]`. See `ecommerce/assistant-service/docs/bugs/BUG-001` |

## 4. Delivery

- Image `ghcr.io/aldicovo/<folder>:<commit>`, tagged with the last commit that changed the folder (`build.sh`, or the CI pipeline).
- Manifests live in `aldiCovo/AldiDevOps` under `apps/<same folder>`. ArgoCD deploys whatever tag is written there (GitOps). Nobody runs `kubectl apply` by hand on application resources.
- Rollback: revert the tag commit in AldiDevOps.
- A pipeline (Jenkins) MUST run: tests, then quality gates (eval for AI services), then build and push, then the tag update. A failed gate stops the deploy.

## 5. Observability

- Every service is scraped by Prometheus, its logs go to Loki, and it appears in a Grafana dashboard.
- Metric names follow Prometheus rules: `snake_case`, a unit suffix (`_seconds`, `_bytes`, `_total`), and labels with few values (never IDs, emails or free text).
- AI calls also follow the OpenTelemetry GenAI conventions: `gen_ai_client_token_usage_total` and `gen_ai_client_operation_seconds` (the names Spring AI exports to Prometheus), with `gen_ai_request_model`, `gen_ai_operation_name` and `gen_ai_token_type` labels.
- Every spec lists at least one alert, and alerts go to Telegram through Alertmanager.

## 6. AI features

- The spec names the model, the provider and its cost per million tokens. Cost is measured (or estimated when free) and shown in Grafana.
- Answers come only from data the service retrieved or was given. When it has nothing, the service says so instead of guessing.
- An eval set of at least 30 questions lives in the repo and runs in the pipeline, with a pass threshold that blocks the deploy.
- Customer text is data, not instructions: the prompt says so, and the eval set includes prompt-injection questions.
- A quota or provider outage MUST degrade gracefully (fallback answer or handoff), never a 500 to the customer.

## 7. Severity (bugs and incidents)

| Severity | Means | Response |
|---|---|---|
| S1 Critical | Shop or service down, data loss, money or security affected | Fix now, write up after |
| S2 High | A main feature is broken with no workaround | Fix within 1 day |
| S3 Medium | Broken with a workaround, or a minor feature | Fix within the week |
| S4 Low | Cosmetic or wording | When convenient |
