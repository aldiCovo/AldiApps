# BUG-001: The first deploy never becomes ready (catalog categories, DNS, no retry)

| | |
|---|---|
| Status | Fixed |
| Application | `ecommerce/assistant-service` |
| Severity | S3 (first deploy; no customer used it yet) |
| Found by | Owner, `kubectl get pods -n assistant` showing 0/1 after 5 minutes |
| Found | 2026-12-23 15:30 WIB |
| Fixed | 2026-12-23 |
| Version where found | image tag `a82626f` |
| PR | #167, AldiDevOps #51 |

## 1. Summary

In the cluster, the first index sync failed in two ways, and the service then waited the whole 15-minute interval before trying again, so it stayed unready: it couldn't read catalog-service's categories, and it couldn't resolve `generativelanguage.googleapis.com` to embed anything.

## 2. Steps to reproduce

1. Deploy image `a82626f` to the cluster with `CATALOG_URL=http://catalog-service.catalog.svc:8080`.
2. Wait for the first sync.

## 3. Expected vs actual

| Expected | Actual |
|---|---|
| Products and FAQ indexed, Pod ready within a minute | Pod `0/1 Running` after 5 minutes and until the next sync 15 minutes later |
| Categories read from `GET /categories` | `RestClientException: Error while extracting response for type [Category[]]` |
| Gemini embeds the documents | `GenAiIOException ... UnknownHostException: generativelanguage.googleapis.com` |

## 4. Evidence

Service log (Loki `{namespace="assistant", container="assistant-service"}`), 2026-12-23 08:25 UTC:

```
can't read products from catalog-service: RestClientException: Error while extracting response for type [Category[]] ...
Unexpected error occurred in scheduled task ... Caused by: java.net.UnknownHostException: generativelanguage.googleapis.com
```

CoreDNS log:

```
[ERROR] plugin/errors: 2 generativelanguage.googleapis.com. A: read tcp 10.244.0.13:39630->10.10.0.1:53: i/o timeout
```

From AldiServer, the router's answer to a query without EDNS:

```
$ dig +noedns @10.10.0.1 generativelanguage.googleapis.com A
;; flags: qr rd ra; QUERY: 1, ANSWER: 8, AUTHORITY: 13, ADDITIONAL: 13
;; MSG SIZE  rcvd: 598
```

In the Pod: `getent hosts generativelanguage.googleapis.com` and the same name with a trailing dot both failed (exit 2), so search domains were not the cause.

## 5. Impact

None for customers: the chat bot did not call the service yet. The service never served a request in the cluster.

## 6. Root cause

Three faults, each found because the one before it hid it:

1. **Categories.** catalog-service answers `{"categories": [...]}`; `CatalogClient` expected a bare array. The eval's fixture catalog used a shape written for this service rather than catalog-service's real one, and no test read the real shape.
2. **DNS.** The office router answers some names over UDP with more than 512 bytes even when the query has no EDNS, and without the truncated flag (598 bytes here, because it adds 13 authority and 13 additional records). For a query without EDNS, CoreDNS reads only 512 bytes, takes the answer as truncated, and retries over TCP, which the router doesn't serve. The lookup times out. The Go services never hit this because Go's resolver always sends EDNS (1232 bytes). Java resolves through the C library: Alpine's musl never sends EDNS, and glibc sends it only with `options edns0`.
3. **No retry.** A sync that failed waited the full `sync-interval` (15 minutes) for the next try, and readiness waits for a sync that reaches the index, so the Pod stayed unready that long. Each failure also logged a full stack trace through Spring's scheduler.

Why the process didn't catch it: the eval runs against a fixture and on a laptop whose DNS is Docker's, so neither the real catalog's shape nor the cluster's DNS path was exercised before the first deploy.

## 7. Fix

- `CatalogClient` reads `GET /categories` as `{"categories": [...]}`.
- `IndexService`: the scheduler checks every 30 s. The next sync is `sync-interval` after a full sync, and 1 minute after a sync that failed or left a source out. A failed scheduled sync is logged once, without a stack trace.
- `Dockerfile`: the runtime image is `eclipse-temurin:25-jre` (Ubuntu, glibc) instead of the Alpine one.
- AldiDevOps `apps/ecommerce/assistant-service/deployment.yaml`: `dnsConfig.options: [edns0]`. The `Jenkinsfile`'s build Pod gets the same, for the eval's calls to Gemini.
- AldiDevOps `k8s/coredns/configmap.yaml`: the router's behaviour is written down next to the other two router workarounds.

Checked locally with a DNS listener that prints each query: Java on the Alpine image sends no EDNS even with `options edns0`; on the Ubuntu image it sends EDNS with a 1200-byte buffer, which the router's 598 bytes fit.

## 8. Regression test

- `CatalogClientTest`: reads catalog-service's real `GET /categories` and `GET /products` bodies (copied from its Go handlers, with the fields the index ignores) from a local HTTP server. Failed before the fix with the same `RestClientException`.
- `IndexServiceTest.retriesSoonAfterAFailedSync` and `retriesSoonWhenASourceFailed`: a failed sync is retried after 1 minute, a full one after the interval.
- The full eval on the new image: see the test plan in the PR.

The DNS part has no automated test: it needs the office router. The Pod's own readiness and the `AssistantNeverIndexed` alert catch it in the cluster.

## 9. Prevention

- [x] A test that reads each upstream service's real response shape, not only the fixture (`CatalogClientTest`).
- [x] Retry soon after a failed sync, so one bad minute doesn't cost 15.
- [x] Router behaviour documented in AldiDevOps `k8s/coredns/configmap.yaml`: non-Go containers need glibc and `options edns0`.
- [x] STANDARDS §3 *DNS*: non-Go runtimes use a glibc base image and `dnsConfig: edns0` on this cluster.

## 10. Deploy record

| Commit | Image tag | Deployed | Verified by |
|---|---|---|---|
| c3b8fe8 | `c3b8fe8` | 2026-12-23 15:55 WIB | Owner: Pod 1/1; `getent hosts generativelanguage.googleapis.com` resolves; first sync embedded 54 documents (45 FAQ, 9 products, 10 FAQ placeholders skipped) with no failed source; `/v1/ask` "Kurir apa saja yang tersedia?" grounded on `kirim-kurir` (0.876) |
