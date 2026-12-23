# assistant-service

The Prastika shop's RAG assistant, in Java (Spring Boot 4.2 + Spring AI 2.1). It indexes the shop's products and FAQ in pgvector with Gemini embeddings, and finds the passages that answer a customer's question. The chat bot in chat-service calls it as its `search_shop_knowledge` tool. Requirements, design and decisions: [`SPEC.md`](SPEC.md).

Status: **M1, week 1**: indexing and `/v1/retrieve`. `/v1/ask` (the answer from Gemini) comes in week 2.

## Routes

Everything under `/v1` needs `Authorization: Bearer <INTERNAL_TOKEN>`, otherwise it answers 401. JSON uses `snake_case`, and errors are `{"error": "..."}`.

| Request | Does |
|---|---|
| `POST /v1/retrieve` | Takes `{"question", "top_k"}`: a question of at most 1,000 characters, and `top_k` from 1 to 20 (default `ASSISTANT_TOP_K`). Answers `{"route", "chunks": [{"source", "id", "title", "text", "score"}]}`, best first, with only the chunks scoring at least `ASSISTANT_MIN_SCORE`. When `route` is `tools`, the question is about live data (the customer's orders, payments or vouchers, or current stock), and `chunks` is empty: the bot should use its own tools. Answers 503 `{"error": "quota"}` or `{"error": "timeout"}` when Gemini refuses |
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
| `CATALOG_URL` | yes | | `http://catalog-service.catalog.svc:8080` |
| `ASSISTANT_TOP_K` | no | 4 | Chunks per question |
| `ASSISTANT_MIN_SCORE` | no | 0.55 | Similarity a chunk needs, tuned with the eval |
| `ASSISTANT_SYNC_INTERVAL` | no | `PT15M` | Time between syncs (ISO-8601) |
| `ASSISTANT_EMBEDDING_MODEL` | no | `gemini-embedding-001` | Changing it needs `POST /v1/reindex` |
| `ASSISTANT_FAQ_DIR` | no | `knowledge/faq` | |
| `PORT`, `METRICS_PORT` | no | 8080, 9091 | |

## Metrics and logs

Prometheus reads `:9091/metrics`. Besides the JVM's, it has the same `http_requests_total{route,code}` and `http_request_duration_seconds{route}` as the Go services, plus:

| Metric | Meaning |
|---|---|
| `assistant_requests_total{endpoint,outcome}` | `outcome` is `grounded`, `ungrounded` or `tools` |
| `assistant_retrieval_top_score` | Best similarity per question, as a histogram |
| `assistant_index_documents{source}` | Documents per source |
| `assistant_index_last_success_timestamp_seconds` | Last sync without errors |
| `assistant_index_sync_failures_total{source}` | `product`, `faq` or `index` (writing the vectors failed) |

Logs are one JSON line each, with `msg` and `level`. Every request is logged with `method`, `path`, `route`, `status` and `ms`, never the question.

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
