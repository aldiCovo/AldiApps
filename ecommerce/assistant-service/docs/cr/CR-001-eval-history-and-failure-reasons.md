# CR-001: Eval history, failure reasons and model versions

| | |
|---|---|
| Status | Done |
| Application | `ecommerce/assistant-service` |
| Size | Normal |
| Requested by | Aldi (owner), from reader feedback on the LinkedIn article |
| Created | 2026-12-28 |
| Approved | 2026-12-28, by the owner |
| Spec affected | `SPEC.md` §10 (metrics, dashboard), §11 (eval), §12 (pipeline) |
| PR | #174, AldiDevOps #56 |

## 1. Background

The eval gate proves that a build passed when it was pushed. It says little else:

- **Pass or fail only.** A failed question lists the checks it missed, but not whether retrieval or the model was at fault, which is the first thing to know when fixing it.
- **No history.** Scores live in each build's `eval-report.md`, and Jenkins keeps the artifacts of the last 10 builds. A slow decline doesn't show anywhere.
- **No record of the model's version.** The report doesn't say which model answered.
- **A provider error loses the report.** When Gemini refuses a question twice, the runner throws, and the results of the questions already asked are never written.

This is phase 1 of 4 of the eval roadmap. The later phases (a nightly eval, questions from real handoffs, security and variance tests) get their own CRs and build on the numbers added here.

### What was checked first (2026-12-28)

| Question | Finding |
|---|---|
| Is `gemini-3.5-flash-lite` an alias that can move? | No. Google documents it as a *stable* name. The moving alias is `gemini-flash-lite-latest`, which we don't use |
| Is there a dated name to pin instead? | No. The API lists no dated variant of it, nor of `gemini-embedding-001` |
| Can the version be read? | Yes, from the model's metadata (`GET /v1beta/models/<model>`): `3.5-flash-lite-07-2026` and `001`. The `modelVersion` in an answer only repeats the model's name, so it is no use here |
| Does JUnit already split by category? | Yes, as `eval.<category>` classes. What is missing is the reason and the score |

## 2. Proposed change

Each eval run says, per category, how many questions passed, and gives every failed question one reason. It records the model versions, and its numbers go to Prometheus, so Grafana's **Asisten AI** dashboard shows the trend. The assistant's answers, prompt, threshold and gate do not change.

## 3. Scope

| In scope | Out of scope |
|---|---|
| A reason per failed question, in the JUnit XML, the report and the metrics | Changing questions, the gate or the prompt |
| `eval-summary.json` as a Jenkins artifact | A nightly eval and drift alerts (phase 2) |
| Model names and versions in every report | Questions from handoffs, number checks (phase 3) |
| A test that rejects moving or preview model names | Variance runs, retrieval-only stage (phase 4) |
| Pushgateway, a scrape job and dashboard panels in AldiDevOps | Detecting a change Google makes without a new version: only a repeated eval can (phase 2) |

## 4. Acceptance criteria

- [x] AC1 Given a question fails, then its JUnit failure message, its row in `eval-report.md` and its entry in `eval-summary.json` carry exactly one reason from §5.
- [x] AC2 Given an expected source was not among the retrieved chunks, then the reason is `retrieval_miss`. Given it was, and the answer is still wrong, then the reason is `generation_miss`.
- [x] AC3 Given Gemini refuses a question twice, then that question fails with `provider_error`, the remaining questions are still asked, all reports are written, and the run fails. After 3 such questions in a row the rest are marked `provider_error` without being asked: each would wait a minute for a quota that is gone, and 40 of them outlast the pipeline's 45 minutes. (The limit of 3 was added while building.)
- [x] AC4 `eval-summary.json` holds the score per category, overall score, p50 and p95 latency, estimated cost, failures by reason, commit, time, and the name and version of both models.
- [x] AC5 Given the model metadata can't be read, then the version is `unknown` and the eval's result doesn't change.
- [ ] AC6 Given the gate fails, then the summary is still archived and pushed.
- [ ] AC7 Given Pushgateway is down, then the build prints a warning and its result doesn't change.
- [x] AC8 Grafana shows the score per category over time, failures by reason, and the model versions of the latest run.
- [x] AC9 Given a default model name ends in `-latest`, or contains `-preview` or `-exp`, then `mvn test` fails.
- [x] AC10 The gate is unchanged: at least 90% overall, and 100% on unanswerable and injection.

## 5. Technical design

**Reasons.** The first that applies:

| Reason | When |
|---|---|
| `provider_error` | `/v1/ask` gave no answer after the retry, or `/v1/retrieve` didn't when it was needed to tell the two misses apart |
| `route_miss` | The route differs from the expected one |
| `retrieval_miss` | The question has `sources_any`, and none of them was retrieved |
| `generation_miss` | Everything else: the right chunks were there but the answer is wrong, or the question should have been refused |

`/v1/ask` returns only the sources the model *cited*, and none when it says `TIDAK_TAHU`, so it can't tell the two misses apart. When a question with `sources_any` fails, the runner therefore asks `POST /v1/retrieve` the same question and looks for the expected source there. That needs no change to the service's API, calls no chat model, and costs one embedding per failed question.

**Runner** (`src/test/.../eval`): the reason logic goes in `EvalSet`, next to `check`, and the reports in a new `EvalReport`, so both are unit-tested without a model. `AssistantEval` keeps the HTTP calls. It writes to `target/eval-reports/`:

| File | For |
|---|---|
| `TEST-assistant-eval.xml` | Jenkins, as today, with the reason at the start of the failure message |
| `eval-report.md` | People, as today, with the reason and the model versions |
| `eval-summary.json` | New: Jenkins artifact |
| `eval-metrics.prom` | New: Prometheus text format, pushed by the pipeline |

**Metrics.** Pushed under `job="assistant-eval"`, with `source="build"`. Phase 2 uses `source="scheduled"` ([CR-002](CR-002-weekly-eval-and-drift-alerts.md)).

| Metric | Labels | Meaning |
|---|---|---|
| `assistant_eval_overall_score` | | Share of all questions passed, 0–1. Not computed in Grafana from the categories, because one that is renamed or removed would count for 30 more days |
| `assistant_eval_score` | `category` | The same per category |
| `assistant_eval_questions` | `category` | Questions asked |
| `assistant_eval_failures` | `reason` | Failed questions, 0 included |
| `assistant_eval_latency_seconds` | `quantile` (0.5, 0.95) | `/v1/ask` latency in the run |
| `assistant_eval_estimated_cost_usd` | | Estimated cost of the run |
| `assistant_eval_model_info` | `operation` (chat/embedding), `model`, `version` | Always 1 |
| `assistant_eval_last_run_timestamp_seconds` | | When the run finished |

The commit is in the JSON only: as a label it would add new series with every build (STANDARDS §5).

**Pipeline** (`Jenkinsfile`, eval stage, `post { always }`): archive `eval-summary.json`, then `curl -X PUT` the metrics file to Pushgateway, with a 10 s timeout and a failure that only warns.

**AldiDevOps**: `prom/pushgateway:v1.11.4` in `apps/ecommerce/monitoring/exporters.yaml`, one replica and no Ingress. A scrape job with `honor_labels: true`. A new row **Eval** in `dashboards/assistant.json`. Panels use `last_over_time(...[30d])`, so a Pushgateway restart, which forgets the last push, leaves no empty panel. The model versions are the exception: there it would show old versions next to the current one, so that panel stays empty until the next build.

### Alternatives

| Option | Why not |
|---|---|
| Expose the scores from assistant-service | The eval runs against a throwaway copy inside the build Pod, which Prometheus never sees |
| Prometheus' remote-write receiver | Opens writing to all of Prometheus, and one sample per build turns stale after 5 minutes |
| Jenkins' Prometheus plugin | Exports build results and durations, not our scores |

## 6. Impact

| Area | Impact |
|---|---|
| API / contract | None |
| Data / migration | None |
| Config / secrets | No new Secret. The runner reads the `GEMINI_API_KEY` already in the build Pod |
| Other services | New Pushgateway in `monitoring` |
| Resources (RAM/CPU) | Pushgateway: request 10m / 32Mi, limit 64Mi |
| Cost (AI tokens, etc.) | Two free metadata calls per run, and one embedding per failed question |
| Dashboard / alerts | New **Eval** row. No alert yet (phase 2) |
| Docs (README, SPEC) | README *Eval* and SPEC §10–§12 |

## 7. Risks and rollback

| Risk | Mitigation |
|---|---|
| Pushgateway has no login: any Pod in the cluster could push false scores | No Ingress, and nothing decides on these numbers: the release gate stays inside the build |
| Trends reach back only 30 days, Prometheus' retention | Enough to see drift. Each milestone's report stays in `eval/reports/` |
| Few builds, so few points | Expected: phase 2 adds one point a day |
| The build deploys an image whose behaviour didn't change | Normal for any change in this folder. The smoke test covers it |

Rollback: revert the AldiApps PR and the AldiDevOps PR, in either order. The push only warns when Pushgateway is missing.

## 8. Test plan

| Test | Type | Result |
|---|---|---|
| Each reason, and their order (AC1, AC2) | Unit: `EvalSetTest.givesAFailedQuestionOneReason` | Pass (2026-12-28) |
| Markdown, JUnit, JSON and metrics from fixed results, including a provider error and an unknown version (AC1, AC3–AC5) | Unit: `EvalReportTest`, `EvalModelsTest` | Pass (2026-12-28) |
| Default model names are not moving or preview ones (AC9) | Unit: `EvalModelsTest` | Pass (2026-12-28) |
| Full run with `eval/run-local.sh`: 40 questions, four files written (AC4, AC10) | Eval | Pass (2026-12-28): 40/40, p50 1.3 s, p95 4.1 s, $0.0084, `3.5-flash-lite-07-2026` |
| A copy with 4 questions, 3 of them broken on purpose: one `retrieval_miss`, one `generation_miss`, one `route_miss`. The gate failed and the summary was still written (AC2, first half of AC6) | Manual | Pass (2026-12-28) |
| A stub that always answers 503: 3 questions tried twice, 37 not asked, all four files written, run failed after 3 minutes (AC3) | Manual | Pass (2026-12-28) |
| Metrics pushed to a local Pushgateway, read by Prometheus and shown in Grafana 13.2.5 with this dashboard (AC8) | Manual | Pass (2026-12-28) |
| A failed build in Jenkins archives and pushes its scores (second half of AC6) | Manual | When it first happens |
| First Jenkins build with Pushgateway not yet deployed: warns and passes (AC7) | Manual | Not run: Pushgateway was deployed first |
| First build with it: the scores are in the cluster's Prometheus (AC8) | Manual | Pass (2026-12-28), build #7: 40/40, p50 1.1 s, p95 1.6 s |

## 9. Deploy record

| Commit | Image tag | Deployed | Verified by |
|---|---|---|---|
| 7f55cb1 | `7f55cb1` | 2026-12-28 15:30 WIB | Jenkins build #7 with its smoke test, Pod ready, scores read from Prometheus |
