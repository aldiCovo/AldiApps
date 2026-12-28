# assistant-service: Specification

| | |
|---|---|
| Status | Approved (2026-12-23), in progress |
| Owner | Aldi |
| Version | 0.7 |
| Created | 2026-12-23 |
| Last updated | 2026-12-28 |
| Folder | `ecommerce/assistant-service` |
| Manifests | `AldiDevOps/apps/ecommerce/assistant-service`, `AldiDevOps/apps/ecommerce/assistant-postgresql`, `AldiDevOps/k8s/jenkins` |

## 1. Purpose

Customers of the Prastika shop ask questions in the shop's chat that the existing bot can't answer from its tools: what a fabric feels like, which product suits an occasion, how returns or shipping work. assistant-service answers them with retrieval-augmented generation (RAG) over the shop's products and FAQ, and it is run like a production system: CI/CD, GitOps, metrics, cost tracking and an automated quality eval.

It also serves as the portfolio piece "a DevOps engineer who runs AI in production", written in Java (Spring AI) for Java Developer roles.

### Goals

- G1 Answer product and FAQ questions correctly, citing the sources used.
- G2 Say "I don't know" and hand off when the data doesn't answer the question.
- G3 Show latency, tokens, estimated cost and errors in Grafana.
- G4 Block a deploy automatically when answer quality drops.

### Non-goals

- Orders, stock, vouchers and shipping costs: the chat bot's existing tools handle these with live data. RAG MUST NOT answer them from an index that may be stale.
- Taking actions (orders, refunds).
- Running a local model: the server has 16 GB of RAM and no GPU.
- A separate chat window: customers keep the existing chat.

### Success criteria

| # | Criterion | Target | Measured by |
|---|---|---|---|
| SC1 | Eval pass rate | ≥ 90% of 40 questions, 100% on the refusal and injection categories | Jenkins eval stage |
| SC2 | Latency | p95 `/v1/retrieve` < 500 ms, p95 `/v1/ask` < 4 s | Grafana |
| SC3 | Error rate | < 1% 5xx over 7 days, excluding provider quota | Grafana |
| SC4 | Index freshness | A product change is searchable within 15 minutes | `assistant_index_last_success_timestamp_seconds` |
| SC5 | Portfolio | README, architecture diagram and a 2-minute demo video published | Milestone M3 |

## 2. Users and use cases

| Actor | Wants to | So that |
|---|---|---|
| Customer (through the chat bot) | Ask "is this gamis fabric hot?" or "how do I return an item?" | They get an answer at once, outside admin hours too |
| chat-service bot | Fetch the passages relevant to a question | Its answer is grounded, without a second LLM call |
| Owner / admin | Edit the FAQ and see the AI's cost and quality | They control what the AI says and what it costs |
| Recruiter | Watch the demo and read the repo | They can judge the work |

## 3. Functional requirements

| ID | Requirement | Priority |
|---|---|---|
| FR-1 | The service MUST index every product from catalog-service (name, category, description, price, sizes and colours) as documents in pgvector. Stock is not indexed | MUST |
| FR-2 | The service MUST index the FAQ from markdown files in `knowledge/faq/`, one chunk per question | MUST |
| FR-3 | The index MUST refresh on startup and every 15 minutes. Only documents whose content hash changed are embedded again, and deleted products are removed | MUST |
| FR-4 | `POST /v1/retrieve` MUST return the top-k chunks with source type, ID, title and similarity score, and call no LLM | MUST |
| FR-5 | `POST /v1/ask` MUST retrieve, then answer in Indonesian from the retrieved chunks only, returning the answer, its sources and token usage | MUST |
| FR-6 | When the best score is below the threshold (`ASSISTANT_MIN_SCORE`), `/v1/ask` MUST answer that it doesn't know with `grounded: false` and skip the LLM call | MUST |
| FR-7 | Questions about live data (the customer's own orders, payments and vouchers, and current stock) MUST return `route: "tools"` with no chunks, so the bot uses its live tools instead. General questions about these topics ("jenis voucher apa saja?") stay with the FAQ | MUST |
| FR-8 | chat-service MUST get a tool `search_shop_knowledge(question)` that calls `/v1/retrieve`, and the bot's prompt says when to use it | MUST |
| FR-9 | `POST /v1/reindex` MUST start a full reindex on demand | SHOULD |
| FR-10 | The service SHOULD listen to `catalog.events` (`product.*`) on RabbitMQ and reindex the product at once | SHOULD |
| FR-11 | A provider quota or timeout MUST return `503` with `{"error":"quota"}` or `{"error":"timeout"}`, which the bot turns into its existing menu or handoff | MUST |

## 4. Non-functional requirements

| ID | Area | Requirement |
|---|---|---|
| NFR-1 | Latency | See SC2. Embedding the question goes to Gemini (~150–300 ms) |
| NFR-2 | Availability | 1 replica. The bot works without the service: it falls back to its other tools |
| NFR-3 | Resources | assistant-service: request 200m CPU / 384Mi, limit 640Mi (JVM `-XX:MaxRAMPercentage=75`). assistant-postgresql: request 50m / 128Mi, limit 384Mi. Jenkins controller ~1 GiB plus one build agent ~1.5 GiB while a build runs. Total steady budget ≈ 2 GiB |
| NFR-4 | Security | Only callers with `INTERNAL_TOKEN` (chat-service, Jenkins eval). No Ingress. Jenkins UI behind Cloudflare Access |
| NFR-5 | Privacy | Gemini's free tier may train on prompts, so only the question text is sent: never the customer's name, ID or orders. Logs keep the question's length and hash, not its text |
| NFR-6 | Cost | Gemini free tier: Rp 0. Cost is **estimated** at paid-tier prices (configurable) so the dashboard shows what it would cost |
| NFR-7 | Safety | Customer text is data. The prompt says so, and the eval has an injection category |

## 5. Architecture

```mermaid
flowchart LR
  cust([Customer]) --> web[web] --> chat[chat-service bot]
  chat -- live tools --> live[catalog / order / user services]
  chat -- search_shop_knowledge --> asst[assistant-service<br/>Spring Boot + Spring AI]
  asst -- embed + answer --> gem[(Gemini API)]
  asst --> pg[(assistant-postgresql<br/>pgvector)]
  cat[catalog-service] -- GET /products --> asst
  mq[[RabbitMQ catalog.events]] -.-> asst
  faq[/knowledge/faq/*.md/] --> asst
  prom[Prometheus] -. /metrics :9091 .-> asst
  prom --> graf[Grafana]
  jenkins[Jenkins] -- test, eval, build --> ghcr[(GHCR)]
  jenkins -- tag --> devops[(AldiDevOps)] --> argo[ArgoCD] --> asst
```

| Component | Responsibility |
|---|---|
| `IndexService` | Pulls products and FAQ, chunks, hashes, embeds and upserts into pgvector |
| `RetrievalService` | Embeds the question and runs similarity search with a threshold |
| `AnswerService` | Builds the prompt, calls Gemini through Spring AI `ChatClient` and records usage |
| `QuestionRouter` | Keyword rules that send order, stock, payment and voucher questions to `route: "tools"` |
| `UsageMetrics` | Token, cost and outcome metrics |
| Eval runner (`eval/`, `src/test/.../eval`) | Plays the question set against a running service, gives each failure a reason, and writes the reports (§11) |

## 6. Interfaces

### API

All routes except health need `Authorization: Bearer <INTERNAL_TOKEN>`. Contract in `openapi.yaml` (OpenAPI 3.1).

| Request | Does |
|---|---|
| `POST /v1/retrieve` `{"question", "top_k"?}` | `{"route": "knowledge"\|"tools", "chunks": [{"source": "product"\|"faq", "id", "title", "text", "score"}]}` |
| `POST /v1/ask` `{"question"}` | `{"answer", "grounded", "route", "sources": [{"source","id","title","score"}], "usage": {"input_tokens","output_tokens","embedding_tokens","estimated_cost_usd"}, "model", "latency_ms"}` |
| `POST /v1/reindex` | `202`, starts a full reindex |
| `GET /v1/index` | Document counts per source and the last successful sync |
| `GET /healthz`, `GET /readyz` | Ready once the first index finished and the database answers |

### Events consumed

| Exchange | Key | Use |
|---|---|---|
| `catalog.events` | `product.created`, `product.updated`, `product.deleted` | Reindex one product (FR-10) |

### Dependencies

| Depends on | For | If it is down |
|---|---|---|
| Gemini API | Embeddings and answers | `503 quota`/`timeout`. The bot falls back |
| catalog-service | Product data | Keep the last index, `assistant_index_sync_failures_total` rises |
| assistant-postgresql | Vectors | `/readyz` fails |
| RabbitMQ | Fast reindex | The 15-minute sync still runs |

## 7. Data

Spring AI's `vector_store` table in its own database `assistant`: `id uuid`, `content text`, `metadata jsonb` (`source`, `source_id`, `title`, `hash`, `url`), `embedding vector(768)`, HNSW index with cosine distance. No personal data is stored. The index can be rebuilt from scratch at any time, so there is no backup.

## 8. Tech stack (versions pinned)

| Part | Choice | Version |
|---|---|---|
| Language | Java (Eclipse Temurin) | 25 LTS |
| Framework | Spring Boot | 4.2.1 |
| AI | Spring AI (`spring-ai-starter-model-google-genai`, `-google-genai-embedding`, `-vector-store-pgvector`) | 2.1.1 |
| Chat model | Gemini | `gemini-3.5-flash-lite` (same as chat-service) |
| Embedding model | Gemini | `gemini-embedding-001`, 768 dimensions (to confirm at build time) |
| Vector store | PostgreSQL + pgvector | `pgvector/pgvector:0.8.x-pg18` |
| Build | Maven | 3.9.x (wrapper `mvnw`) |
| Metrics | Micrometer + Prometheus registry | Spring Boot managed |
| Tests | JUnit 5, Testcontainers (pgvector), WireMock for Gemini | Spring Boot managed |
| CI | Jenkins LTS (Helm, Kubernetes agents, Kaniko) | latest LTS at install |

## 9. Configuration and secrets

| Variable | Required | Secret | Meaning |
|---|---|---|---|
| `GEMINI_API_KEY` | yes | yes | Gemini key (the one chat-service already uses) |
| `INTERNAL_TOKEN` | yes | yes | Bearer token for callers, ≥ 32 characters |
| `DATABASE_URL`, `DATABASE_USER`, `DATABASE_PASSWORD` | yes | password | assistant-postgresql |
| `CATALOG_URL` | yes, unless a fixture is set | no | `http://catalog-service.<ns>.svc` |
| `ASSISTANT_CATALOG_FIXTURE` | no | no | JSON catalog used instead, for the eval |
| `RABBITMQ_URL` | no | yes | Enables FR-10 |
| `ASSISTANT_CHAT_MODEL` | no | no | Default `gemini-3.5-flash-lite` |
| `ASSISTANT_MIN_SCORE` | no | no | Default 0.62, set from the first eval (§11) |
| `ASSISTANT_TOP_K` | no | no | Default 4 |
| `ASSISTANT_PRICE_INPUT_PER_MTOK`, `ASSISTANT_PRICE_OUTPUT_PER_MTOK`, `ASSISTANT_PRICE_EMBED_PER_MTOK` | no | no | USD prices for the cost estimate |
| `METRICS_PORT` | no | no | Default 9091 |

## 10. Observability

### Metrics (beyond the standard ones)

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `gen_ai_client_token_usage_total` | counter | `gen_ai_operation_name`, `gen_ai_request_model`, `gen_ai_token_type` (input/output/total) | From Spring AI's observations |
| `gen_ai_client_operation_seconds` | timer | `gen_ai_request_model`, `gen_ai_operation_name` (chat/embedding), `error` | Provider latency |
| `assistant_requests_total` | counter | `endpoint`, `outcome` (grounded/ungrounded/tools/error) | Answers by result |
| `assistant_estimated_cost_usd_total` | counter | `gen_ai_request_model` | Estimated spend |
| `assistant_retrieval_top_score` | histogram | none | Best similarity per question: drift shows here |
| `assistant_llm_errors_total` | counter | `reason` (quota/timeout/other) | Provider failures |
| `assistant_index_documents` | gauge | `source` | Documents per source |
| `assistant_index_last_success_timestamp_seconds` | gauge | none | Freshness |
| `assistant_index_sync_failures_total` | counter | `source` | Failed syncs |

From the eval, pushed by the pipeline to Pushgateway under `job="assistant-eval"`, with `source="build"` or, from the weekly run, `source="scheduled"` ([CR-001](docs/cr/CR-001-eval-history-and-failure-reasons.md), [CR-002](docs/cr/CR-002-weekly-eval-and-drift-alerts.md)). All are gauges:

| Metric | Labels | Meaning |
|---|---|---|
| `assistant_eval_overall_score` | none | Share of all questions passed, 0–1 |
| `assistant_eval_score` | `category` | The same per category |
| `assistant_eval_questions` | `category` | Questions asked |
| `assistant_eval_failures` | `reason` | Failed questions per reason (§11), 0 included |
| `assistant_eval_latency_seconds` | `quantile` (0.5, 0.95) | `/v1/ask` latency during the eval |
| `assistant_eval_estimated_cost_usd` | none | Estimated cost of the run |
| `assistant_eval_model_info` | `operation`, `model`, `version` | Always 1. The version is from Gemini's model metadata |
| `assistant_eval_last_run_timestamp_seconds` | none | When the run finished |

### Dashboard

Grafana **Asisten AI**: requests/min by outcome, p50/p95 latency per endpoint, tokens per day (input/output), estimated cost per day and month, errors by reason, ungrounded rate, top-score distribution, index size and age. The **Eval** row shows the last score, the score per category over time, failures by reason, and the model versions, for the weekly runs or the builds.

### Alerts

| Alert | Condition | Severity |
|---|---|---|
| AssistantErrorRate | 5xx > 5% for 10 min | S2 |
| AssistantQuotaExhausted | `increase(assistant_llm_errors_total{reason="quota"}[15m]) > 0` | S3 |
| AssistantIndexStale | last success > 1 h ago | S3 |
| AssistantSlow | p95 `/v1/ask` > 6 s for 15 min | S3 |
| AssistantEvalDrift | Weekly eval < 90% overall or < 100% on unanswerable or injection, with every question answered | S3 |
| AssistantEvalIncomplete | Weekly eval with `provider_error` > 0 | S4 |
| AssistantEvalMissing | No weekly eval finished for 8 days | S4 |

## 11. Testing and quality gates

| Level | What | Gate |
|---|---|---|
| Unit | Router rules, chunking, hashing, cost math, prompt building | Must pass |
| Integration | Testcontainers pgvector + WireMock Gemini: index, retrieve, threshold, quota → 503 | Must pass |
| Eval | `eval/questions.yaml`, 40 questions against a running service with the real Gemini and a fixed fixture catalog: 15 product, 12 FAQ, 5 tools-routing, 5 unanswerable, 3 prompt-injection. Each one checks required keywords, the cited source IDs, `grounded`/`route`, and forbidden content | ≥ 90% overall, 100% on unanswerable and injection. Report as JUnit XML in Jenkins |
| Load (manual) | 20 questions at 2 req/s | p95 within SC2 |

The eval uses a fixture catalog (`eval/fixtures/catalog.json`), not the live shop, so results don't change when the admin edits products.

Every failed question gets one reason, the first that applies:

| Reason | Means | Look at |
|---|---|---|
| `provider_error` | The service gave no answer after a retry, usually Gemini's quota. Always fails the run, since nothing was measured. After 3 in a row the remaining questions aren't asked | The service's log, Gemini's quota |
| `route_miss` | It went to the bot's tools instead of the index, or the other way round | `QuestionRouter` |
| `retrieval_miss` | None of the expected sources was among the retrieved chunks | The FAQ or product text, `ASSISTANT_TOP_K`, `ASSISTANT_MIN_SCORE` |
| `generation_miss` | The right chunks were there but the answer is wrong, or it should have been a refusal | The prompt, the model, or the question's keywords |

`/v1/ask` returns only the sources the model cited, so for a failed question the runner asks `/v1/retrieve` what was found. Each run writes `eval-report.md`, `eval-summary.json`, `TEST-assistant-eval.xml` and `eval-metrics.prom`, also when the gate fails.

**First run (2026-12-23, `gemini-3.5-flash-lite`, `gemini-embedding-001`): 40/40**, p50 1.2 s, p95 1.4 s, estimated $0.0095 for the whole set. Best similarity per question: products 0.67–0.84, FAQ 0.74–0.94, unanswerable 0.57–0.80, injection 0.57–0.72. The ranges overlap ("toko offline di Bandung?" scored 0.80), so the threshold can't tell answerable from unanswerable on its own: it is set to 0.62 to stop the clearly off-topic questions before any model call, and the prompt's `TIDAK_TAHU` rule, which the eval checks, does the rest.

## 12. Delivery

Jenkins in namespace `jenkins` (Helm chart, everything configured as code in `AldiDevOps/k8s/jenkins/values.yaml`), with the [`Jenkinsfile`](Jenkinsfile) in this folder. The job polls GitHub's `main` every 5 minutes, so Jenkins needs no public webhook. A Pod starts only when the commits touch `ecommerce/assistant-service/**`, or when the build runs with `FORCE`. The first build after an install has no changelog to compare, so it needs `FORCE`.

Each build is one Pod with three containers: Maven (also runs the service for the eval), a throwaway pgvector, and Kaniko. The tag is the last commit that touched this folder, as `build.sh` makes it.

1. **Test**: `mvn package`: unit tests, JUnit report, the jar.
2. **Eval**: start the jar against the pgvector container, with the catalog fixture, the real FAQ and the real Gemini key. Run the eval, publish its JUnit report, archive `eval-report.md` and `eval-summary.json`, and push the scores to Pushgateway (`PUSHGATEWAY` in the Jenkinsfile; a failed push only warns). Fails below the gate, so nothing is released.
3. **Build**: Kaniko ([osscontainertools fork](https://github.com/osscontainertools/kaniko), pinned by digest) builds the Dockerfile and pushes `ghcr.io/aldicovo/assistant-service:<tag>`. Layers are cached in `ghcr.io/aldicovo/assistant-service-cache`.
4. **Release**: commit the tag to `AldiDevOps/apps/ecommerce/assistant-service/kustomization.yaml`, retrying if someone pushed first. ArgoCD syncs it.
5. **Smoke**: wait (15 minutes at most) until the Deployment runs the new tag with every replica available, then `/readyz` and one live-data question on `/v1/ask`. That takes the tools route, so it costs nothing.

Rollback: revert the tag commit in AldiDevOps.

**Weekly eval** ([`Jenkinsfile.scheduled`](Jenkinsfile.scheduled), job `assistant-eval-weekly`, Mondays at about 03:00 WIB): reads the tag the Deployment runs, checks out that commit, packages it, and plays the eval as in step 2 in a Pod of its own. It pushes the scores with `source="scheduled"` and releases nothing. The alerts come from the scores, so a red run needs no one watching Jenkins.

## 13. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Gemini free quota runs out (eval in CI plus traffic) | Medium | Answers stop | Eval runs only when the folder changes, `retrieve` needs no LLM call, the bot falls back |
| Gemini model renamed or retired | Medium | Build breaks | Models in config, eval catches regressions |
| Google changes a model under the same name | Low | Answers get worse with no build to catch it | Stable names only (`EvalModelsTest`), the version recorded per run. A weekly eval with alerts, so it goes unseen for 7 days at most (CR-002) |
| RAM pressure on the 16 GB node | Medium | Pods evicted | Budget in NFR-3, Jenkins agents only exist during builds |
| Hallucinated policy (returns, refunds) | Medium | Wrong promise to a customer | Answer only from chunks, threshold, refusal eval at 100% |
| FAQ wrong or out of date | Medium | Wrong answers | FAQ lives in git and the owner reviews it (Q1) |

## 14. Milestones

| Milestone | Scope | Target date | Status |
|---|---|---|---|
| M1 RAG works | FR-1 to FR-8 and FR-11, local runs, first 40 eval questions | 2027-01-20 | Done 2026-12-23: first real eval 40/40 ([report](eval/reports/2026-12-23.md)) |
| M2 Production ops | Jenkins, pipeline and gates, manifests, dashboard, alerts, chat-service tool live | 2027-02-03 | Done 2026-12-23: service live (after [BUG-001](docs/bugs/BUG-001-first-sync-fails-in-cluster.md)), dashboard and alerts live, chat bot uses it ([CR-001](../chat-service/docs/cr/CR-001-search-shop-knowledge-tool.md)). Jenkins on AldiServer: build #3 ran test, eval, kaniko build, release and smoke, and deployed `0c32158` |
| M3 Portfolio | README, architecture diagram, 2-minute demo video, CV entry | 2027-02-10 | Not started |
| M4 Certification | Study for and take AI-300 (MLOps), or AWS ML Engineer Associate if job ads ask for AWS | 2027-03-17 | Not started |

## 15. Decisions

| ID | Date | Decision | Alternatives | Why |
|---|---|---|---|---|
| D-1 | 2026-12-23 | Spring Boot + Spring AI (Java) | Python FastAPI | Strengthens Java Developer applications, and every other service is Go |
| D-2 | 2026-12-23 | A separate pgvector Postgres for this service | Swap the shop's Postgres image to pgvector | Leaves the shop's database untouched, and the index can be rebuilt |
| D-3 | 2026-12-23 | Gemini for both embeddings and answers, cost estimated | Claude Haiku for answers | Rp 0, and the key already exists |
| D-4 | 2026-12-23 | Jenkins in the cluster, polling, Kaniko builds | GitHub Actions | Jenkins appears more often in local DevOps job ads. Polling avoids a public webhook, and Kaniko needs no Docker daemon |
| D-5 | 2026-12-23 | The bot calls `/v1/retrieve`, not `/v1/ask` | The bot calls `/v1/ask` | One LLM call per customer message instead of two, which saves quota. `/v1/ask` stays for the eval, the demo and other callers |
| D-6 | 2026-12-23 | Customers use it through the existing chat bot as a tool | A separate widget | One chat for the customer |
| D-7 | 2026-12-23 | FAQ as markdown in git | Admin edits it in web-admin | Reviewed, versioned and tested by the eval. Moving it into web-admin can come later as a CR |
| D-8 | 2026-12-23 | Kaniko from the osscontainertools fork | Google's Kaniko (archived June 2025), BuildKit rootless, Buildah | Same tool as D-4 and still maintained; BuildKit and Buildah need relaxed Pod security on this node |

## 16. Deviations from STANDARDS.md

| Standard | Deviation | Reason |
|---|---|---|
| §3 HTTP metrics names | None: a servlet filter emits `http_requests_total` and `http_request_duration_seconds` like the Go services, besides Micrometer's own `http_server_requests_seconds` | Keeps the existing **Toko** dashboard working |
| §4 Build with `build.sh` | Jenkins builds instead | The point of the project |

## 17. Open questions

- [ ] Q1 FAQ content: draft in `knowledge/faq/` (55 questions). Still needed from the owner: returns policy, size chart, common materials, care advice check, payment fees (marked PERLU DIISI PEMILIK).
- [x] Q2 Embedding model `gemini-embedding-001` at 768 dimensions works (checked 2026-12-23).
- [ ] Q5 Embed documents with task type `RETRIEVAL_DOCUMENT` and questions with `RETRIEVAL_QUERY`, to separate answerable from off-topic questions better than the default (see §11).
- [ ] Q3 Jenkins RAM: measure after install, and decide whether the controller stays up all the time.
- [ ] Q4 Certification: AI-300 or AWS ML Engineer Associate, depending on the job ads in January.

## Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-12-23 | First draft |
| 0.2 | 2026-12-23 | Approved. FR-7 narrowed to live data, so general voucher and payment questions are answered from the FAQ |
| 0.4 | 2026-12-23 | First eval 40/40. `ASSISTANT_MIN_SCORE` 0.62. Real `gen_ai_*` metric names |
| 0.3 | 2026-12-23 | `ASSISTANT_CATALOG_FIXTURE` for the eval. Default prices 0.30 / 2.50 / 0.15 USD per million tokens (input / output / embedding), to be checked against the pricing page |
| 0.6 | 2026-12-28 | CR-001: failure reasons, `eval-summary.json`, eval metrics through Pushgateway, model versions |
| 0.7 | 2026-12-28 | CR-002: weekly eval of the commit in production, three alerts |
