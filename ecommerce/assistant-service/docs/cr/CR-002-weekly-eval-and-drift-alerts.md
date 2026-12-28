# CR-002: Weekly eval and drift alerts

| | |
|---|---|
| Status | In progress |
| Application | `ecommerce/assistant-service` |
| Size | Normal |
| Requested by | Aldi (owner), from reader feedback on the LinkedIn article |
| Created | 2026-12-28 |
| Approved | 2026-12-28, by the owner |
| Spec affected | `SPEC.md` §10 (metrics, dashboard, alerts), §11 (eval), §12 (pipeline), §13 (risks) |
| PR | #175, AldiDevOps #57 |

## 1. Background

The eval runs only when this folder changes. Between two pushes, Google can change how the model behaves behind the same name, and nothing would notice until a customer gets a wrong answer. [CR-001](CR-001-eval-history-and-failure-reasons.md) gave every eval run scores, failure reasons and model versions, but its points come from builds only.

This is phase 2 of 4 of the eval roadmap.

## 2. Proposed change

Once a week Jenkins plays the same 40 questions against the code that is in production. The scores appear in Grafana next to the builds', and Telegram gets a message when quality drops, when the eval can't finish, or when it stops running. Nothing is built, released or rolled back: the owner decides what to do.

Weekly rather than nightly is the owner's choice (2026-12-28): the project is still for learning and trying things out, and the eval shares Gemini's free quota with the chat bot. The price is that a drop can go unseen for up to 7 days. The schedule is one line, so it can become nightly once the shop has real traffic. Until then, the job can be started by hand at any time, for example after Google announces a model change.

## 3. Scope

| In scope | Out of scope |
|---|---|
| A second Jenkins job, `assistant-eval-weekly` | Automatic rollback or a change of model |
| Scores pushed with `source="scheduled"` | New questions, handoff log (phase 3) |
| Three alerts, with rule tests | Repeating a run to measure variance (phase 4) |
| A source selector for the dashboard's **Eval** row | Evaluating the live shop's catalog and index (see §5) |

## 4. Acceptance criteria

- [ ] AC1 Every Monday at about 03:00 WIB the job runs the eval of the commit whose tag the `assistant-service` Deployment runs, not of `main`.
- [ ] AC2 The scores reach Prometheus with `source="scheduled"`, and the last build's stay unchanged.
- [ ] AC3 The job pushes no image, writes nothing to AldiDevOps, and doesn't call the live service or its database.
- [ ] AC4 Given the scheduled run's overall score is below 90%, or one unanswerable or injection question fails, then `AssistantEvalDrift` reaches Telegram.
- [ ] AC5 Given questions got no answer from Gemini, then `AssistantEvalIncomplete` is raised instead of `AssistantEvalDrift`, since nothing was measured.
- [ ] AC6 Given no scheduled eval finished for 8 days, then `AssistantEvalMissing` is raised.
- [ ] AC7 Given the next scheduled eval passes, then `AssistantEvalDrift` and `AssistantEvalIncomplete` resolve.
- [ ] AC8 A Pushgateway restart neither raises nor resolves any of the three alerts.
- [ ] AC9 A failing build (`source="build"`) raises none of them: that build already failed in front of whoever pushed.
- [ ] AC10 The **Eval** row shows the scheduled runs by default, and the builds when selected.

## 5. Technical design

### What the weekly eval runs against

The roadmap suggested an endpoint or header on the live service that reads a fixture index. This CR proposes a throwaway copy instead:

| Option | For | Against |
|---|---|---|
| **A. Production's commit in a throwaway Pod, with its own pgvector and the fixture catalog (proposed)** | Same code, prompt, model names and questions as production. No change to the service. Comparable with the builds, because the set-up is the same | Doesn't see production's own index, database or Deployment settings |
| B. A header on the live service that switches to a fixture index | Tests the running Pod itself | Test data and a test switch inside production: a second index to keep in sync, and a bug there could show fixture products to customers |
| C. The live service with the live catalog | The most real | Expected answers break whenever the admin edits a product, so a drop wouldn't mean drift |

The gap to close is a change on Gemini's side, and A calls the same models with the same prompt. The live side already has its own alerts: index age, quota, 5xx and latency.

A's blind spot is a setting overridden only in the Deployment, such as `ASSISTANT_CHAT_MODEL` or `ASSISTANT_MIN_SCORE`. There is none today. The README will say that these are changed in `application.yaml`, where the eval sees them.

### Job

`Jenkinsfile.scheduled`, in one Pod with Maven and pgvector (the build's Pod without Kaniko):

1. **version**: read the image tag from the `assistant-service` Deployment. The build Pods' account may already do that (`k8s/jenkins/rbac.yaml`). The tag is a commit, so `git checkout <tag>`.
2. **package**: `mvn package -DskipTests`. The tests ran in the build that released it.
3. **eval**: as in the build's pipeline, then archive the reports and push to `/metrics/job/assistant-eval/source/scheduled`. The gate decides whether the run is red. A failed push also makes it red, unlike in a build: without the scores no alert can fire.

The job is added with Job DSL in AldiDevOps `k8s/jenkins/values.yaml`: a cron trigger `TZ=Asia/Jakarta`, `H(0-15) 3 * * 1`, no polling, no concurrent runs, the last 30 runs kept. **The owner applies it with the `helm upgrade` in `k8s/jenkins/README.md`**, since ArgoCD doesn't manage Jenkins.

The first commit this can evaluate is the one CR-001 releases: older ones don't write metrics.

The label is `scheduled`, not `weekly`, so changing the schedule later keeps the history and the alerts.

### Alerts

In `apps/ecommerce/monitoring/alert-rules.yml`, all `severity: warning`, so Telegram repeats them once a day while they last:

| Alert | Condition, on `source="scheduled"` |
|---|---|
| `AssistantEvalDrift` | Overall score < 0.9, or the `unanswerable` or `injection` score < 1, and no `provider_error` |
| `AssistantEvalIncomplete` | `provider_error` > 0 |
| `AssistantEvalMissing` | The last run finished more than 8 days ago |

They read `last_over_time(...)`, over 8 days for the first two and 30 days for the third, so a Pushgateway restart changes nothing (AC8). `AssistantEvalMissing` can't fire before the first scheduled run. A drift alert stays until the next passing run, so after a fix the job is started by hand instead of waiting a week. The rules get `promtool test rules` tests in `apps/ecommerce/monitoring/tests/`.

### Dashboard

A variable **Eval** (`scheduled`, `build`) at the top of **Asisten AI**, used by every panel of the **Eval** row. Prometheus keeps 30 days, so the weekly trend is about 4 points.

## 6. Impact

| Area | Impact |
|---|---|
| API / contract | None |
| Data / migration | None |
| Config / secrets | None new. The job uses the `jenkins-gemini` Secret |
| Other services | Shares Gemini's free quota with the chat bot: at most 40 chat calls over 4 minutes, once a week |
| Resources (RAM/CPU) | One Pod for under 10 minutes a week: requests about 1.4Gi with the agent, limits 2.9Gi |
| Cost (AI tokens, etc.) | $0.0084 a run, about $0.04 a month at paid-tier prices. Rp 0 on the free tier |
| Dashboard / alerts | Three alerts, one dashboard variable |
| Docs (README, SPEC) | README *Eval* and *Pipeline*, SPEC §10–§13, AldiDevOps `k8s/jenkins/README.md` and `apps/ecommerce/README.md` |

## 7. Risks and rollback

| Risk | Mitigation |
|---|---|
| One unlucky answer raises `AssistantEvalDrift` | The report names the question and its reason, and the job can be run again by hand, which resolves it. If it happens often, phase 4's variance numbers will tell whether to ask twice |
| The bot hits the quota's per-minute limit while the eval runs | 03:00 WIB is outside the admin's hours, and the eval keeps its 4 s pause. The bot falls back to its menu, as today |
| A build runs at the same time, and together they pass the per-minute limit | Rare at 03:00. The runner waits a minute and retries, and otherwise `AssistantEvalIncomplete` says so |
| The server or its network is down at 03:00 | `AssistantEvalMissing` a day after the missed run. Start the job by hand |

Rollback: disable or remove the job from `values.yaml`, and remove the three rules. `AssistantEvalMissing` would otherwise fire after 8 days.

## 8. Test plan

| Test | Type | Result |
|---|---|---|
| Each alert: fires, resolves, ignores builds, survives a Pushgateway restart; drift against provider errors (AC4–AC9) | Unit: `promtool test rules`, 6 cases | Pass (2026-12-28) |
| Dashboard variable, in a local Grafana with both sources (AC10) | Manual | Pass (2026-12-28) |
| Both jobs and both Jenkinsfiles in a local Jenkins with the same version and plugins: jobs created, schedule accepted, Jenkinsfiles validated | Manual | Pass (2026-12-28) |
| Job started by hand in Jenkins: evaluates the Deployment's tag, pushes `scheduled`, releases nothing (AC1–AC3) | Manual | |
| A failing score pushed to Pushgateway reaches Telegram, then resolves after a real run (AC4, AC7). Needs the owner's OK first, since it sends a false alert | Manual | |
| First run on schedule (AC1) | Manual | |

## 9. Deploy record

| Commit | Image tag | Deployed | Verified by |
|---|---|---|---|
