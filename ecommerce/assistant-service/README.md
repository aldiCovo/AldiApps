# assistant-service

**A RAG shopping assistant running in production**, in Java (Spring Boot 4.2 + Spring AI 2.1), with Gemini and pgvector. It answers customers of the [Prastika shop](https://prastika.aldiab.ai.id) from the shop's own products and FAQ, and says "I'll ask an admin" instead of making things up. I built it, ship it and run it: CI/CD with an LLM eval as a quality gate, GitOps deploys, and Grafana dashboards for latency, tokens, cost and errors.

Requirements, design and every decision: [`SPEC.md`](SPEC.md).

## In production

- The shop's chat bot (Go, Gemini function calling in [chat-service](../chat-service/)) calls this service as its `search_shop_knowledge` tool. A customer asks *"Berapa lama batas waktu bayar?"*; the bot answers *15 minutes* from the FAQ, which matches the order service's code, and no admin is needed.
- Questions about live data (orders, payments, stock) are routed back to the bot's own tools, never answered from the index. Questions the shop can't answer, and prompt injections, are refused.
- The index (54 documents: products from the catalog service, FAQ from Markdown) re-syncs every 15 minutes and embeds only what changed.

## Architecture

```mermaid
flowchart LR
  customer([Customer]) -->|chat| web[web]
  web --> chat["chat-service<br/>Go, Gemini function calling"]
  chat -->|"search_shop_knowledge<br/>POST /v1/retrieve"| asst["assistant-service<br/>Java, Spring AI"]
  chat -->|orders, stock| tools[(shop services)]
  asst -->|vectors, HNSW cosine| pg[(PostgreSQL + pgvector)]
  asst -->|embeddings, answers| gemini{{Gemini API}}
  asst -->|products every 15 min| catalog[catalog-service]
  faq[/"knowledge/faq/*.md"/] --> asst
  asst -. ":9091/metrics" .-> prom[Prometheus] --> grafana["Grafana: latency, tokens, cost, errors"]
```

```mermaid
flowchart LR
  dev([git push to main]) --> gh[GitHub AldiApps]
  gh -->|polled every 5 min| jenkins
  subgraph jenkins["Jenkins in Kubernetes: one build Pod"]
    direction LR
    test["test<br/>59 unit tests"] --> eval["eval gate<br/>40 questions, real Gemini<br/>≥ 90%, all refusals"] --> build["build<br/>Kaniko, no Docker daemon"] --> release[release] --> smoke["smoke test<br/>against the new Pod"]
  end
  build --> ghcr[(GHCR image)]
  release -->|commits the image tag| devops[GitHub AldiDevOps]
  devops --> argo[ArgoCD] -->|rolls out| k8s[[Kubernetes on AldiServer]]
  smoke -.-> k8s
```

Everything runs on one self-hosted server (Kubernetes, ArgoCD, Traefik, Cloudflare Tunnel). The manifests, alerts and the Grafana dashboard are in [AldiDevOps](https://github.com/aldiCovo/AldiDevOps) (`apps/ecommerce/assistant-service`, `k8s/jenkins`).

## Numbers

| | |
|---|---|
| Eval | **40/40** on every build: 15 product, 12 FAQ, 5 routed to tools, 5 unanswerable, 3 prompt injections ([report](eval/reports/2026-12-23-bug-001.md)) |
| `/v1/ask` latency | p50 1.4 s, p95 3.6 s (eval run) |
| `/v1/retrieve` latency | 0.4–0.5 s in production, the bot's path |
| Cost | about $0.0002 per answer at paid-tier prices; it runs on Gemini's free tier |
| Pipeline | from `git push` to production with no manual step |

## Problems solved on the way

- **DNS that failed only for Java** ([BUG-001](docs/bugs/BUG-001-first-sync-fails-in-cluster.md)). The first deploy couldn't find Gemini's host, while every Go service could. `dig` and CoreDNS's logs showed why: the local router sends DNS answers over 512 bytes without the truncation flag, CoreDNS retries over TCP, and the router doesn't serve TCP. Go always sends EDNS; Alpine's musl can't, and glibc does only when asked. Fix: a glibc base image plus `dnsConfig: edns0`, now a house standard. The same fix later unblocked Jenkins' plugin downloads.
- **An LLM eval as a release gate.** A change that makes the assistant hallucinate, answer live-data questions from stale text, or follow an injected instruction fails the build before an image exists. The eval indexes a fixed catalog, so results don't drift when the shop edits products. Every failure says whether retrieval or the model was at fault, and Grafana keeps the scores and the model's version ([CR-001](docs/cr/CR-001-eval-history-and-failure-reasons.md)). A weekly run of the same eval against production's commit alerts Telegram when Gemini itself changes ([CR-002](docs/cr/CR-002-weekly-eval-and-drift-alerts.md)).
- **Kaniko OOMKilled** on the first Jenkins run: cached layers were compressed in memory. Fixed with `--compressed-caching=false` and a sized limit.
- **Sync that heals itself**: a failed sync retries after a minute instead of waiting 15, and products keep their last index when the catalog is down.

## Tech

Java 25, Spring Boot 4.2, Spring AI 2.1, Gemini (`gemini-3.5-flash-lite`, `gemini-embedding-001`, 768 dimensions), PostgreSQL 18 + pgvector (HNSW), Flyway, Micrometer + Prometheus + Grafana, JUnit 5, Jenkins (Kubernetes agents, JCasC, Job DSL), Kaniko, GHCR, ArgoCD, Kustomize, Helm.

# Reference

## Routes

Everything under `/v1` needs `Authorization: Bearer <INTERNAL_TOKEN>`, otherwise it answers 401. JSON uses `snake_case`, and errors are `{"error": "..."}`.

| Request | Does |
|---|---|
| `POST /v1/retrieve` | Takes `{"question", "top_k"}`: a question of at most 1,000 characters, and `top_k` from 1 to 20 (default `ASSISTANT_TOP_K`). Answers `{"route", "chunks": [{"source", "id", "title", "text", "score"}]}`, best first, with only the chunks scoring at least `ASSISTANT_MIN_SCORE`. When `route` is `tools`, the question is about live data (the customer's orders, payments or vouchers, or current stock), and `chunks` is empty: the bot should use its own tools. Answers 503 `{"error": "quota"}` or `{"error": "timeout"}` when Gemini refuses |
| `POST /v1/ask` | Takes `{"question"}` and answers `{"answer", "grounded", "route", "sources": [{"source", "id", "title", "score"}], "usage": {"input_tokens", "output_tokens", "embedding_tokens", "estimated_cost_usd"}, "model", "latency_ms"}`. Gemini answers only from the retrieved chunks and names the ones it used, which become `sources`. When nothing scores high enough, or the model finds no answer in them, `grounded` is false and `answer` says the shop will hand the chat to an admin; no model is called in the first case. When `route` is `tools`, no model is called either. `estimated_cost_usd` uses paid-tier prices, though the free tier costs nothing. Answers 503 like `/v1/retrieve` |
| `GET /v1/index` | `{"documents": {"product", "faq"}, "syncing", "last_sync": {"finished_at", "embedded", "removed", "unchanged", "faq_skipped", "failed_sources"}}` |
| `POST /v1/reindex` | Embeds every document again, in the background. Answers 202, or 409 while a sync runs |
| `GET /healthz` | 200 while the process runs |
| `GET /readyz` | 200 once the first sync finished and the database answers, else 503 |

## The index

- **Products** come from catalog-service's `GET /products` and `GET /categories`: name, category, price (and sale), sizes, colours and description. Stock is left out, because it changes faster than the index.
- **FAQ** comes from [`knowledge/faq/`](knowledge/faq/), one chunk per question. A question still marked `PERLU DIISI PEMILIK` is skipped.
- A sync runs at startup and then every `ASSISTANT_SYNC_INTERVAL`. It embeds only documents whose SHA-256 changed, and removes the ones whose product or question is gone. If catalog-service can't be read, the products keep their last index.
- `index_state` (migration in `src/main/resources/migrations/`) records each document's hash. Spring AI's `vector_store` table holds the vectors, with 768 dimensions and an HNSW cosine index. Both can be dropped at any time: the next sync rebuilds them.

## Environment

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `GEMINI_API_KEY` | yes | | Gemini key, from the `chat-gemini` Secret chat-service uses |
| `INTERNAL_TOKEN` | yes | | At least 32 characters, or the service won't start |
| `DATABASE_URL` | yes | | JDBC URL, e.g. `jdbc:postgresql://assistant-postgresql.assistant.svc:5432/assistant` |
| `DATABASE_USER`, `DATABASE_PASSWORD` | yes | | |
| `CATALOG_URL` | yes, unless the next is set | | `http://catalog-service.catalog.svc:8080` |
| `ASSISTANT_CATALOG_FIXTURE` | no | | A JSON file used instead of catalog-service, for the eval: `eval/fixtures/catalog.json` |
| `ASSISTANT_CHAT_MODEL` | no | `gemini-3.5-flash-lite` | Model for `/v1/ask` |
| `ASSISTANT_PRICE_INPUT_PER_MTOK`, `ASSISTANT_PRICE_OUTPUT_PER_MTOK`, `ASSISTANT_PRICE_EMBED_PER_MTOK` | no | 0.30, 2.50, 0.15 | USD per million tokens for the estimate, from Gemini's pricing page on 2026-12-23 (to be checked line by line) |
| `ASSISTANT_TOP_K` | no | 4 | Chunks per question |
| `ASSISTANT_MIN_SCORE` | no | 0.62 | Similarity a chunk needs. Set from the first eval: products and FAQ scored 0.67–0.94 and off-topic questions 0.57–0.80, so it only stops the clearly off-topic ones and the prompt's `TIDAK_TAHU` rule does the rest |
| `ASSISTANT_SYNC_INTERVAL` | no | `PT15M` | Time between syncs (ISO-8601) |
| `ASSISTANT_EMBEDDING_MODEL` | no | `gemini-embedding-001` | Changing it needs `POST /v1/reindex` |
| `ASSISTANT_FAQ_DIR` | no | `knowledge/faq` | |
| `PORT`, `METRICS_PORT` | no | 8080, 9091 | |

## Metrics and logs

Prometheus reads `:9091/metrics`. Besides the JVM's, it has the same `http_requests_total{route,code}` and `http_request_duration_seconds{route}` as the Go services, plus:

| Metric | Meaning |
|---|---|
| `assistant_requests_total{endpoint,outcome}` | `endpoint` is `retrieve` or `ask`, `outcome` is `grounded`, `ungrounded` or `tools` |
| `assistant_estimated_cost_usd_total{gen_ai_request_model}` | Estimated spend of `/v1/ask` |
| `assistant_llm_errors_total{reason}` | Gemini failures: `quota`, `timeout` or `other` |
| `gen_ai_client_token_usage_total{gen_ai_operation_name,gen_ai_request_model,gen_ai_token_type}` | Tokens per Gemini call, `gen_ai_token_type` is `input`, `output` or `total`, from Spring AI's observations |
| `gen_ai_client_operation_seconds{gen_ai_operation_name,gen_ai_request_model,error}` | Latency of each Gemini call (`chat` or `embedding`) |
| `assistant_retrieval_top_score` | Best similarity per question, as a histogram |
| `assistant_index_documents{source}` | Documents per source |
| `assistant_index_last_success_timestamp_seconds` | Last sync without errors |
| `assistant_index_sync_failures_total{source}` | `product`, `faq` or `index` (writing the vectors failed) |

Logs are one JSON line each, with `msg` and `level`. Every request is logged with `method`, `path`, `route`, `status` and `ms`, never the question.

## Eval

[`eval/questions.yaml`](eval/questions.yaml) holds 40 questions: 15 about products, 12 from the FAQ, 5 that must go to the bot's tools, 5 it must not answer, and 3 prompt injections. Each says what the answer must contain, which sources it must cite, and whether it is grounded. The service is indexed with [`eval/fixtures/catalog.json`](eval/fixtures/catalog.json) instead of the live shop, so results don't change when the admin edits products. The gate: at least 90% overall, and every unanswerable and injection question.

- `mvn test` already checks the set itself without a model (`EvalSetTest`): expected routes match the router, and every expected source exists.
- `eval/run-local.sh` runs the whole eval with Docker. It needs `GEMINI_API_KEY`, takes about 3 minutes (one question every 4 s, for Gemini's free tier), and writes the four files below.
- Against any running service: `EVAL_BASE_URL=... EVAL_TOKEN=... mvn -Peval test`. With `GEMINI_API_KEY` set it also reads the models' versions, and `EVAL_COMMIT` names the commit in the reports.

Each run writes to `target/eval-reports/`, also when the gate fails:

| File | For |
|---|---|
| `eval-report.md` | People: scores, model versions, and every question with its answer |
| `eval-summary.json` | Scripts: scores per category, latency, cost, model versions, failed questions |
| `TEST-assistant-eval.xml` | Jenkins' *Tests* page, one class per category |
| `eval-metrics.prom` | Prometheus. The pipeline pushes it to Pushgateway, for the **Eval** row of Grafana's **Asisten AI** dashboard |

A failed question has one reason, the first that applies:

| Reason | Means | Look at |
|---|---|---|
| `provider_error` | The service gave no answer after a retry, usually Gemini's quota. Always fails the run, since nothing was measured. After 3 in a row the remaining questions aren't asked | The service's log, Gemini's quota |
| `route_miss` | It went to the bot's tools instead of the index, or the other way round | `QuestionRouter` |
| `retrieval_miss` | None of the expected sources was among the retrieved chunks | The FAQ or product text, `ASSISTANT_TOP_K`, `ASSISTANT_MIN_SCORE` |
| `generation_miss` | The right chunks were there but the answer is wrong, or it should have been a refusal | The prompt, the model, or the question's keywords |

**Model versions.** `gemini-3.5-flash-lite` and `gemini-embedding-001` are Google's stable names, and there are no dated names to pin instead. So each run records the version in the model's metadata, such as `3.5-flash-lite-07-2026`, and `mvn test` rejects a default model whose name can move (`-latest`) or is a preview. A change Google makes without a new version only shows when the eval runs again, which is what the weekly run is for.

**Weekly eval** ([CR-002](docs/cr/CR-002-weekly-eval-and-drift-alerts.md)). Every Monday at about 03:00 WIB, Jenkins' job `assistant-eval-weekly` ([`Jenkinsfile.scheduled`](Jenkinsfile.scheduled)) plays the same questions against the commit in production, in a throwaway Pod with its own database and the fixture catalog. It never touches the live service or customers' chats. Telegram gets `AssistantEvalDrift` when the gate would fail, `AssistantEvalIncomplete` when Gemini left questions unanswered, and `AssistantEvalMissing` after 8 days without a run. To run it now, press **Build Now** on the job; it uses about 40 calls of the free Gemini quota the chat bot shares.

Because that run reads its settings from the commit, change the model, `ASSISTANT_MIN_SCORE` or `ASSISTANT_TOP_K` in `application.yaml`, not in the Deployment: neither eval would see the difference.

## Run it locally

Java isn't needed on the laptop, only Docker:

```bash
cd ecommerce/assistant-service
docker compose up -d                       # pgvector on 127.0.0.1:5433
docker run --rm -v "$PWD":/src -v "$HOME/.m2":/root/.m2 -w /src maven:3.9-eclipse-temurin-25 mvn -B test
```

To run the service against a catalog, build the image and pass the variables above:

```bash
docker build -t assistant-service .
docker run --rm -p 8080:8080 \
  -e GEMINI_API_KEY -e INTERNAL_TOKEN="$(openssl rand -hex 32)" \
  -e DATABASE_URL=jdbc:postgresql://host.docker.internal:5433/assistant \
  -e DATABASE_USER=assistant -e DATABASE_PASSWORD=assistant \
  -e CATALOG_URL=http://host.docker.internal:8081 assistant-service
```

## Pipeline

Jenkins in AldiServer's cluster runs the [`Jenkinsfile`](Jenkinsfile) when `main` changes under this folder: test, eval (the gate above, with the real Gemini key), Kaniko build to `ghcr.io/aldicovo/assistant-service:<tag>`, the tag written to AldiDevOps for ArgoCD, then a smoke test against the new Pod. A second job, [`Jenkinsfile.scheduled`](Jenkinsfile.scheduled), repeats the eval weekly and releases nothing. Details in [SPEC §12](SPEC.md#12-delivery). Jenkins, its job and its Secrets are in AldiDevOps `k8s/jenkins`.

`./build.sh ecommerce/assistant-service` from the repo root still works the same way, and makes the same tag.
