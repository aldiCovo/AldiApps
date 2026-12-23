# <Application name>: Specification

<!-- Copy to <app>/SPEC.md. Delete these comments. Defaults come from docs/STANDARDS.md: write only what is specific to this project, and record anything that breaks a standard under "Deviations". -->

| | |
|---|---|
| Status | Draft / Approved / In progress / Done |
| Owner | <name> |
| Version | 0.1 |
| Created | YYYY-MM-DD |
| Last updated | YYYY-MM-DD |
| Folder | `<path in AldiApps>` |
| Manifests | `AldiDevOps/apps/<path>` |

## 1. Purpose

<!-- Two or three sentences: what problem it solves and for whom. -->

### Goals

- G1 ...

### Non-goals

- ...

### Success criteria

<!-- Measurable: numbers someone can check. -->

| # | Criterion | Target | Measured by |
|---|---|---|---|
| SC1 | | | |

## 2. Users and use cases

| Actor | Wants to | So that |
|---|---|---|
| | | |

## 3. Functional requirements

| ID | Requirement | Priority |
|---|---|---|
| FR-1 | The service MUST ... | MUST / SHOULD / MAY |

## 4. Non-functional requirements

| ID | Area | Requirement |
|---|---|---|
| NFR-1 | Latency | p95 of `<route>` under ... |
| NFR-2 | Availability | |
| NFR-3 | Resources | Requests ... / limit ... (state the RAM budget) |
| NFR-4 | Security | |
| NFR-5 | Privacy | |
| NFR-6 | Cost | |

## 5. Architecture

<!-- A mermaid diagram, then one line per component. -->

```mermaid
flowchart LR
  a[Caller] --> b[This service] --> c[(Data store)]
```

| Component | Responsibility |
|---|---|
| | |

## 6. Interfaces

### API

<!-- Each route, or link to an OpenAPI 3.1 file in the folder. -->

| Request | Auth | Does |
|---|---|---|
| | | |

### Events published / consumed

| Exchange / topic | Key | Payload | Direction |
|---|---|---|---|

### Dependencies

| Depends on | For | If it is down |
|---|---|---|

## 7. Data

<!-- Tables, indexes, retention, what personal data is kept and why. -->

## 8. Tech stack (versions pinned)

| Part | Choice | Version |
|---|---|---|

## 9. Configuration and secrets

| Variable | Required | Secret | Meaning |
|---|---|---|---|

## 10. Observability

### Metrics (beyond the standard ones)

| Metric | Type | Labels | Meaning |
|---|---|---|---|

### Dashboard

<!-- Name and panels. -->

### Alerts

| Alert | Condition | Severity |
|---|---|---|

## 11. Testing and quality gates

| Level | What | Gate |
|---|---|---|
| Unit | | Must pass |
| Integration | | Must pass |

## 12. Delivery

<!-- Pipeline stages, deploy, rollback. Defaults in STANDARDS §4. -->

## 13. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|

## 14. Milestones

| Milestone | Scope | Target date | Status |
|---|---|---|---|

## 15. Decisions

<!-- One row per choice that is hard to undo. Never delete a row: mark it Superseded by D-n. -->

| ID | Date | Decision | Alternatives | Why |
|---|---|---|---|---|
| D-1 | | | | |

## 16. Deviations from STANDARDS.md

| Standard | Deviation | Reason |
|---|---|---|

## 17. Open questions

- [ ] ...

## Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | YYYY-MM-DD | First draft |
