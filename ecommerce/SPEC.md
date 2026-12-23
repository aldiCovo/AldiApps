# Prastika online shop: Specification

<!-- System-level spec for the whole shop. Each service's routes, events and variables stay in the root README.md; this file holds the why, the requirements and the decisions. New services get their own <service>/SPEC.md, like assistant-service. -->

| | |
|---|---|
| Status | Live (spec written after the fact, describing the system as built) |
| Owner | Aldi |
| Version | 1.0 |
| Created | 2026-12-23 |
| Last updated | 2026-12-23 |
| Folder | `ecommerce/` (12 applications) |
| Manifests | `AldiDevOps/apps/ecommerce` (one ArgoCD Application, `ecommerce`) |
| Public URLs | https://prastika.aldiab.ai.id (shop), https://prastika.aldiab.ai.id/admin (admin), https://grafana.aldiab.ai.id |
| Write-up | `AldiDevOps/docs/prastika/README.md` |

## 1. Purpose

Prastika is an online clothing shop (muslimah fashion and women's wear). Customers browse, search, fill a cart, use vouchers, pay and follow their order from paid to shipped in real time, and they chat with the shop. Admins manage products, prices, sales, vouchers, orders, users and chat.

It is built as Go microservices on a self-built single-node Kubernetes cluster on purpose: to run the hard parts of a real platform end to end (database per service, events that must not be lost, GitOps, monitoring) as a portfolio for DevOps roles.

### Goals

- G1 A complete shop flow: browse → cart → checkout with shipping and voucher → pay → packed → shipped → completed.
- G2 No service reads another's database. Services cooperate through events (saga + transactional outbox).
- G3 Everything is deployed from Git (ArgoCD), and nothing is applied by hand except Secrets.
- G4 Problems are seen in Grafana and reported on Telegram before a customer notices.

### Non-goals

- Real payments: payment-service simulates the outcome.
- Real courier integration: shipping is a price table by courier and province, and the admin types the tracking number.
- High availability: one node, one replica per service.
- Real email delivery from the order flow: it goes to Mailpit (see Q2).

### Success criteria

| # | Criterion | Target | Measured by |
|---|---|---|---|
| SC1 | Availability of the shop's public URL | ≥ 99% per month | UptimeRobot |
| SC2 | Error rate per service | < 5% 5xx over 10 min (alert threshold) | Prometheus `http_requests_total` |
| SC3 | Latency | p95 < 2 s per route (alert threshold) | `http_request_duration_seconds` |
| SC4 | No lost order events | 0 orders stuck in `pending` or `paying` | Outbox + Grafana **Toko** |
| SC5 | Deploy path | 100% of app changes through `build.sh` (or Jenkins) → AldiDevOps → ArgoCD | Git history |

## 2. Users and use cases

| Actor | Wants to | So that |
|---|---|---|
| Guest | Browse, search and fill a cart without an account | They can shop before signing up |
| Customer | Log in (email + code, Google, phone by WhatsApp), check out, pay, track orders, use vouchers, chat | They buy and know where their order is |
| Admin | Manage catalog, photos, sales, flash sales, vouchers, orders, users, chat and quick replies | They run the shop from one place |
| Chat bot | Answer customers from the shop's data, then hand off to an admin | Customers get answers outside working hours |
| Owner (ops) | Deploy, watch, get alerted | The shop stays up |

## 3. Functional requirements

| ID | Area | Requirement | Service | Priority |
|---|---|---|---|---|
| FR-1 | Catalog | Categories, products with variants (size × colour) and stock per variant, prices in whole rupiah | catalog | MUST |
| FR-2 | Catalog | Per-product sale price ("harga coret") with start and end, decided by the database clock | catalog | MUST |
| FR-3 | Catalog | Flash sale with a quota, shown on the homepage with a countdown | catalog, web | SHOULD |
| FR-4 | Search | Full-text search over name, description, size and colour with typo tolerance, and filters by category, size, colour and stock | search | MUST |
| FR-5 | Accounts | Register with email + 6-digit code, login, password reset by link, Google login, phone verification by WhatsApp | user | MUST |
| FR-6 | Accounts | Tokens are Ed25519 JWTs (1 hour) that other services check with the public JWKS | user | MUST |
| FR-7 | Cart | A guest cart in the browser, a customer cart on the account, merged at login | web, cart | MUST |
| FR-8 | Orders | Create an order (≤ 20 variants × ≤ 20 each, ≤ 5 open orders), shipping by courier and province, saved address | order | MUST |
| FR-9 | Orders | Stock is reserved for 15 minutes while waiting for payment. Expired orders are cancelled and their stock returned | order, catalog | MUST |
| FR-10 | Orders | Statuses `pending → awaiting_payment → paying → paid → packed → shipped → completed`, or `rejected` / `cancelled`. No step can be skipped | order | MUST |
| FR-11 | Vouchers | Percent, amount or free shipping, with minimum subtotal, quota, per-account limit, dates, and vouchers for specific customers | order | MUST |
| FR-12 | Payment | Simulated success or failure, recorded once per order | payment | MUST |
| FR-13 | Realtime | The browser sees order and chat changes at once over WebSockets | realtime | SHOULD |
| FR-14 | Notification | One email per order event in Indonesian, never sent twice for the same event | notification | MUST |
| FR-15 | Chat | One conversation per customer with the admins: product/order cards, quick replies, unread counts, an email when an answer stays unread | chat | MUST |
| FR-16 | Chat bot | AI bot (Gemini, Claude optional) with tools over live shop data and, when assistant-service is configured, the shop FAQ (`search_shop_knowledge`, [CR-001](chat-service/docs/cr/CR-001-search-shop-knowledge-tool.md)); free menu buttons; handoff to an admin | chat | SHOULD |
| FR-17 | Admin | Admin pages with their own login, through admin-service only, with every change logged with the admin's id | admin, web-admin | MUST |
| FR-18 | Admin | Product photos (4 per product) and category photos, stored as JPEG on the server | admin | MUST |
| FR-19 | Legal | `/privasi` and `/syarat` pages, linked from Google's login screen | web | MUST |
| FR-20 | AI assistant | RAG answers over products and FAQ, used by the chat bot. Planned, see [`assistant-service/SPEC.md`](assistant-service/SPEC.md) | assistant | SHOULD |

## 4. Non-functional requirements

| ID | Area | Requirement |
|---|---|---|
| NFR-1 | Latency | p95 < 2 s per route; pages and search feel instant (< 300 ms typical) |
| NFR-2 | Availability | Best effort on one node. A dependency outage degrades a feature, not the shop: an outage of RabbitMQ queues events, NATS loses only signals, the AI falls back to menus |
| NFR-3 | Consistency | Every state change and its event commit in one transaction (outbox). Consumers are idempotent |
| NFR-4 | Security | Only `web`, `web-admin` and Grafana are public, behind Cloudflare Tunnel (no open ports). Write routes need internal tokens (≥ 32 characters), with a separate admin-only token for roles. `HttpOnly`/`Secure` cookies, JSON-only POSTs, Origin check on WebSockets, a strict CSP |
| NFR-5 | Abuse limits | Login lockout after 10 wrong passwords in 15 minutes, code and link limits per hour, chat 20 messages a minute, WebSocket 5 per user and 500 in total |
| NFR-6 | Privacy | Passwords as Argon2id, codes and reset tokens stored as hashes, no query strings in logs, Mailpit never exposed, the AI never gets customer names when the provider may train on them |
| NFR-7 | Resources | Go services request 10m CPU / 32Mi and are limited to ~128Mi each. The whole platform shares a 16 GB node with Studio, saham and the monitoring stack |
| NFR-8 | Cost | Rp 0 running cost beyond electricity and the domain: free tiers (Cloudflare, Gemini, GHCR, Brevo) |

## 5. Architecture

```mermaid
flowchart LR
  user([Customer / Admin]) --> cf[Cloudflare Tunnel] --> traefik[Traefik]
  traefik --> web[web] & wadm[web-admin]
  wadm --> adm[admin-service]
  web --> catalog & search & usr[user] & cart & order & chat & rt[realtime]
  adm --> catalog & usr & order & chat
  order <-- events --> mq[[RabbitMQ]]
  catalog <-- events --> mq
  payment <-- events --> mq
  mq --> search & notif[notification] & assistant[assistant<br/>planned]
  order -- signals --> nats[[NATS]]
  chat -- signals --> nats
  nats --> rt
  search --> es[(Elasticsearch)]
  catalog & usr & order & payment & cart & chat & notif --> pg[(PostgreSQL<br/>one DB per service)]
  chat --> gemini[(Gemini / Claude)]
  notif --> mail[Mailpit]
  argo[ArgoCD] -. GitOps .-> web
  prom[Prometheus · Loki · Grafana · Alertmanager] -. watches .-> web
  prom --> tg([Telegram])
```

| Application | Responsibility | Owns |
|---|---|---|
| `web` | Storefront pages, the only public API gateway for customers, Google login redirect | nothing |
| `web-admin` | Admin pages and the admin cookie | nothing |
| `admin-service` | The admins' only way in, calling internal routes | photos folder |
| `catalog-service` | Products, variants, stock, sales, flash sales, stock reservations | DB `catalog` |
| `search-service` | Search index fed by catalog events | Elasticsearch index |
| `user-service` | Accounts, login, codes, Google, phone, JWT issuing | DB `users` |
| `cart-service` | Customer carts | DB `cart` |
| `order-service` | Orders, vouchers, the saga, expiry loop | DB `orders` |
| `payment-service` | Simulated payments | DB `payments` |
| `notification-service` | Order emails | DB `notification` |
| `realtime-service` | WebSockets that relay NATS signals | nothing |
| `chat-service` | Customer ↔ admin chat, AI bot, reply emails | DB `chat` |
| `assistant-service` (planned) | RAG over products and FAQ | DB `assistant` (pgvector) |

The order saga and the outbox are described in the root README (*order-service → The order saga*) and in the write-up.

## 6. Interfaces

Routes, request and answer shapes, and every environment variable per service: root [`README.md`](../README.md), one section per service. Public routes go only through `web` (`/api/...`) and `web-admin` (`/admin/api/...`): anything not listed there answers 404.

### Events

| Exchange (RabbitMQ, vhost `shop`) | Keys | Published by | Consumed by |
|---|---|---|---|
| `catalog.events` | `product.*`, `stock.reserved`, `stock.rejected` | catalog | search, order, assistant (planned) |
| `order.events` | `order.created`, `order.cancelled`, `order.paid`, `order.rejected`, `order.shipped`, `order.completed`, `payment.requested` | order | catalog, payment, notification |
| `payment.events` | `payment.succeeded`, `payment.failed` | payment | order |

| NATS subject | Payload | Published by | Consumed by |
|---|---|---|---|
| `orders.<user id>` | `{"order_id", "status"}` | order | realtime |
| `chat.<user id>` | `{"type": "chat", "message_id"}` | chat | realtime |

### External dependencies

| Depends on | For | If it is down |
|---|---|---|
| Cloudflare Tunnel | Public access | The shop is unreachable (UptimeRobot alerts) |
| Google OAuth | Google login | Email login still works |
| Fonnte (WhatsApp) | Phone codes | Phone verification answers 502/503 |
| Brevo + Cloudflare Email Routing | Shop email (chat reply emails, codes) | Emails wait or fail and are logged |
| Gemini / Anthropic | Chat bot | Menu buttons and admin handoff still work |
| GHCR | Images | Running Pods keep running, new deploys wait |

## 7. Data

- One PostgreSQL instance (`postgres:18.6-alpine3.24`) with one database and one role per service. Migrations in each service's `migrations/` run at start.
- Orders copy names and prices when created, so catalog changes never rewrite history.
- Personal data: name, email, phone, address (user-service), chat messages (chat-service). Other services keep only user ids.
- Photos in `/var/lib/aldi/photos` on the server, outside images.
- Retention: Prometheus 30 days / 15 GB, Loki 7 days, Mailpit the newest 500 emails.
- **No database backup yet** (R1).

## 8. Tech stack (versions pinned)

| Part | Choice | Version |
|---|---|---|
| Services | Go | 1.27.3 |
| Database | PostgreSQL | 18.6 (alpine 3.24) |
| Events | RabbitMQ (management) | 4.3.7 |
| Signals | NATS (core, no JetStream) | 2.15.2 |
| Search | Elasticsearch | 9.5.5 |
| Frontend | Static HTML/CSS/JS served by Go, Cormorant Garamond font | n/a |
| Chat AI | Gemini `gemini-3.5-flash-lite`, Claude `claude-haiku-5-5` optional | API |
| Cluster | Kubernetes (kubeadm), containerd, Flannel, MetalLB, Traefik | AldiServer, Oracle Linux 10 |
| GitOps | ArgoCD | see AldiDevOps |
| Monitoring | Prometheus, Loki, Alloy, Grafana, Alertmanager, exporters | see AldiDevOps |
| Images | GHCR `ghcr.io/aldicovo/<service>:<commit>` | n/a |

## 9. Configuration and secrets

Per service in the root README. Secrets are made by hand with `kubectl create secret`, with each command written in `AldiDevOps/apps/ecommerce/README.md`, because both repos are public. A Pod that misses a Secret waits while the old Pod keeps serving.

## 10. Observability

- Standard metrics and JSON logs from every Go service (STANDARDS §3), scraped through `prometheus.io` Pod annotations.
- Exporters: node, kube-state-metrics, cAdvisor, CoreDNS, RabbitMQ, NATS, PostgreSQL, blackbox (packet loss).
- Dashboards in Git: **Server**, **Kubernetes**, **Toko**, **Log** (planned: **Assistant AI**).
- 25 alert rules to Telegram: error rate > 5%, p95 > 2 s, crash loops, queues without consumers, disk filling, DNS failures, error-log spikes and more. Full list in `AldiDevOps/apps/ecommerce/README.md#alerts`.
- Watching the watcher: a Watchdog alert pings Healthchecks.io, and UptimeRobot checks the public URLs from outside (added after the 16-hour outage of 2026-11-09).

## 11. Testing and quality gates

| Level | What | Gate |
|---|---|---|
| Unit + integration | `go test -race ./...` per service. Services with a database or broker test against throwaway PostgreSQL, RabbitMQ, Elasticsearch or NATS (`TEST_*_URL`) | Must pass before `build.sh` |
| Fakes | web, admin-service and chat-service test against fake services | Must pass |
| Manual | Checkout, payment and the admin flow on the live shop after each feature | Done by the owner |

## 12. Delivery

`build.sh <folder>` (today) or the Jenkins pipeline (from assistant-service on, see its SPEC): build `ghcr.io/aldicovo/<service>:<commit>` → write the tag into `AldiDevOps/apps/ecommerce/<service>/kustomization.yaml` → ArgoCD syncs. Tools (PostgreSQL, RabbitMQ…) sync before services, and ArgoCD never deletes a tool's volume. Rollback: `git revert` the tag commit.

## 13. Risks

| ID | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | Disk failure or bad migration with no PostgreSQL backup | Low | All orders and accounts lost | Planned: nightly `pg_dump` to off-site storage (Q1) |
| R2 | Single node: any server or network outage takes everything down | Medium | Shop down | Outside monitors (UptimeRobot, Healthchecks.io), quick restore runbook |
| R3 | RAM pressure from Studio, Elasticsearch and Jenkins on 16 GB | Medium | Evictions | Requests and limits on every container, budget per spec |
| R4 | Free-tier limits (Gemini, Brevo, Fonnte) | Medium | Bot, emails or WhatsApp codes stop | Fallbacks and alerts |
| R5 | JWTs can't be revoked within their hour | Low | A removed admin keeps reading for ≤ 1 h | admin-service asks `/me` on every request |

## 14. Milestones

| Milestone | Scope | Date | Status |
|---|---|---|---|
| M1 Core services | user, catalog, search, order saga, payment, web | 2026-11-01 – 11-03 | Done |
| M2 Checkout and admin | Shipping by courier and province, addresses, cancel, admin pages | 2026-11-03 | Done |
| M3 Promotions | Vouchers (#35), sale prices (#37), voucher bar (#48), flash sale (#50), customer vouchers (#60) | 2026-11-06 – 11-12 | Done |
| M4 Chat | Admin chat in three stages (#62–#64), AI bot + menu (#65, #66), reply emails (#68) | 2026-11-12 | Done |
| M5 AI assistant | RAG assistant-service with Jenkins, eval and Grafana | 2027-02-10 | Planned, see its SPEC |
| M6 Backups | PostgreSQL backup and restore test | TBD | Planned |

## 15. Decisions

| ID | Date | Decision | Alternatives | Why |
|---|---|---|---|---|
| D-1 | 2026-11-01 | Go microservices, one database per service | A monolith | To practise the hard parts of a platform, as a DevOps portfolio |
| D-2 | 2026-11-01 | Order saga with a transactional outbox and idempotent consumers | Distributed transactions, a shared DB | No lost or duplicated effects without a shared database |
| D-3 | 2026-11-01 | RabbitMQ for events that must arrive, core NATS for signals that may be lost | One broker for both | The right guarantee per message. The browser recovers from lost signals |
| D-4 | 2026-11-01 | Ed25519 JWT checked with public JWKS | Session lookups, shared secret | Services check tokens without a secret and can't mint them |
| D-5 | 2026-11-01 | Two repos: code (AldiApps), manifests (AldiDevOps), ArgoCD GitOps | `kubectl apply`, Helm per service | Git is the only way in, rollback is a revert |
| D-6 | 2026-11-03 | Separate admin site, cookie and gateway (web-admin + admin-service) | Admin routes inside web | The shop's cookie never reaches admin routes and the other way round |
| D-7 | 2026-11-01 | Simulated payments | Midtrans/Xendit sandbox | Focus on the platform first, and no money risk |
| D-8 | 2026-11-12 | Chat bot on the Gemini free tier with free menu buttons, Claude optional | Claude only | Rp 0, and the menu works when the quota runs out |

## 16. Deviations from STANDARDS.md

| Standard | Deviation | Reason |
|---|---|---|
| §1 Spec before code | This spec was written after the system was built | The standards were created on 2026-12-23. Changes from now on use CRs |
| §4 Pipeline with gates | Services still deploy with `build.sh` after local tests | Jenkins comes with assistant-service. Moving the Go services onto it is a later CR |

## 17. Open questions

- [ ] Q1 PostgreSQL backup: where (off-site), how often, and a restore test.
- [ ] Q2 Real email for order notifications (notification-service still uses Mailpit, while chat reply emails already go through Brevo).
- [ ] Q3 Move all Go services from `build.sh` to the Jenkins pipeline once it runs for assistant-service.
- [ ] Q4 A real payment gateway sandbox (Midtrans/Xendit) as a portfolio item?

## Change log

| Version | Date | Change |
|---|---|---|
| 1.0 | 2026-12-23 | First version, describing the live system |
