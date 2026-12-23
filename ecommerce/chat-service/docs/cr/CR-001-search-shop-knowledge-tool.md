# CR-001: Bot tool `search_shop_knowledge` (shop FAQ and products from assistant-service)

| | |
|---|---|
| Status | Done |
| Application | `ecommerce/chat-service` |
| Size | Normal |
| Requested by | Aldi (owner) |
| Created | 2026-12-23 |
| Approved | 2026-12-23, by the owner |
| Spec affected | `ecommerce/SPEC.md` FR on the chat bot; `ecommerce/assistant-service/SPEC.md` FR-7, D-5 |
| PR | #165, AldiDevOps #48 (env) |

## 1. Background

The chat bot answers free text with Gemini (or Claude) and reads live data through its tools (`search_products`, `get_order`, `shipping_options`, `my_vouchers` and others). For questions about how the shop works it has only the admin's free-text "Info toko" and its own system prompt. Examples: how to pay, how long an order waits for payment, returns, sizes, care, which couriers are used. When the answer is not there, the bot hands the chat to an admin, or worse, guesses.

`ecommerce/assistant-service` now indexes the shop FAQ (55 questions) and the product descriptions, and returns the best-matching passages with their sources on `POST /v1/retrieve`. The 40-question eval passes 40/40. assistant-service SPEC D-5 chose that the bot calls `/v1/retrieve` as a tool and writes the answer itself, so the customer gets one voice and one conversation.

## 2. Proposed change

The bot gets one more tool, `search_shop_knowledge(query)`. The AI calls it for questions about the shop's rules, policies, payment, shipping in general, returns, sizes, materials and care, and for general product questions that `search_products` keyword search answers badly. The tool returns up to 5 passages, each with its source id and score. The AI answers from them, or hands off to an admin when nothing comes back.

Customers notice fewer handoffs for questions the FAQ answers, and answers that match the FAQ word for word on fees, times and rules.

## 3. Scope

| In scope | Out of scope |
|---|---|
| New tool `search_shop_knowledge` in `botTools`, for both the Gemini and the Claude brains | Changing the menu (fixed buttons) answers |
| `ASSISTANT_URL` + `ASSISTANT_TOKEN` config; tool left out when either is empty | Showing sources to the customer |
| System prompt: when to use the tool, and that it never replaces live tools for stock, orders and vouchers | Calling `/v1/ask` (assistant-service's own answer) |
| Timeout 3 s, so a slow assistant never blocks the bot | Caching results in chat-service |
| Deployment env + Secret `chat-assistant-token` in AldiDevOps | Editing FAQ content (owner, assistant-service Q1) |

## 4. Acceptance criteria

- [x] AC1 Given `ASSISTANT_URL` and `ASSISTANT_TOKEN` are set, when the AI asks for its tools, then `search_shop_knowledge` is listed with a `query` string parameter.
- [x] AC2 Given either is empty, then the tool is not offered, and the bot behaves exactly as today. This is the deployed state until the Secret exists.
- [x] AC3 When the AI calls the tool, then chat-service sends `POST {ASSISTANT_URL}/v1/retrieve` with `Authorization: Bearer <token>` and `{"question": <query, cut to 300 characters>, "top_k": 5}`, and returns to the AI at most 5 passages as `[{source, id, title, text, score}]`. The text has no other fields.
- [x] AC4 When assistant-service returns no passages, then the AI reads "tidak ada info di FAQ toko" and the prompt tells it to hand off or say honestly that it doesn't know.
- [x] AC5 When assistant-service is down, slow (over 3 s), answers 401, or answers 5xx, then the tool returns "gagal: layanan toko tidak menjawab" (marked failed), and the turn continues like any failed tool today.
- [x] AC6 When assistant-service routes the query to `tools` (live data), then the tool tells the AI to use the live tools instead.
- [x] AC7 The customer's bearer token and the shipping address are never sent to assistant-service; only the query text is.
- [x] AC8 Existing tests pass unchanged (their harness sets no assistant URL, so the tool list stays the same).

## 5. Technical design

**Config** (`main.go`, `assistantConfig`):

```go
assistantURL:   os.Getenv("ASSISTANT_URL"),   // http://assistant-service.assistant.svc:8080
assistantToken: os.Getenv("ASSISTANT_TOKEN"), // Secret chat-assistant-token, key token
```

**Tool list** (`tools.go`): `botTools` becomes the base list. `(*Shop).tools()` appends `search_shop_knowledge` when the knowledge client is configured. Both brains read `a.shop.tools()` instead of the global.

```go
{"search_shop_knowledge",
 "Cari di FAQ dan info produk toko: cara pesan, pembayaran, batas waktu bayar, pengiriman umum, retur/tukar, ukuran, bahan, perawatan, akun, voucher secara umum. Mengembalikan paling banyak 5 kutipan dengan sumbernya. Bukan untuk stok, pesanan, atau voucher milik pelanggan.",
 map[string]any{"query": map[string]any{"type": "string", "description": "Pertanyaan pelanggan dengan kata-kata sendiri, misalnya \"berapa lama batas bayar\""}},
 []string{"query"}},
```

**Call** (`tools.go`, `run`): a new `post` helper next to `get`, with its own `http.Client{Timeout: 3 * time.Second}`. The reply `{route, chunks:[{source,id,title,text,score}]}` (request `top_k: 5`) is mapped:

| assistant-service reply | What the AI reads |
|---|---|
| `route = "tools"` | `pakai alat data langsung (search_products, get_product, my_orders, get_order, shipping_options, my_vouchers)` (not failed) |
| `chunks` empty | `tidak ada info di FAQ toko` (not failed) |
| chunks | JSON array of at most 5 `{source,id,title,text,score}`, text cut to 600 characters |
| error, timeout, non-200 | `gagal: layanan toko tidak menjawab` (failed) |

**Prompt** (`systemPrompt`), added only when the tool is offered:

> - Untuk pertanyaan cara belanja, pembayaran, pengiriman umum, retur, ukuran, bahan, perawatan, atau akun, cek dulu dengan search_shop_knowledge dan jawab sesuai kutipannya. Stok, harga terkini, pesanan, dan voucher milik pelanggan tetap dari alat data langsung. Kalau kutipan tidak menjawab, katakan jujur dan teruskan ke admin.

**Metrics**: chat-service has no per-tool counter; assistant-service counts each call in `assistant_requests_total{endpoint="retrieve"}` on its "Asisten AI" dashboard. Failures are logged at WARN by chat-service.

**Brains**: `brain.think` takes the offered tools as a parameter, so the Claude and Gemini brains declare the same list (`a.shop.tools()`) instead of the global `botTools`.

## 6. Impact

| Area | Impact |
|---|---|
| API / contract | None for chat-service's own routes. New outbound call to assistant-service `/v1/retrieve` (its contract: assistant-service SPEC §6) |
| Data / migration | None |
| Config / secrets | New env `ASSISTANT_URL`, `ASSISTANT_TOKEN` (Secret `chat-assistant-token`, `optional: true`) |
| Other services | Depends on assistant-service when configured; works without it |
| Resources (RAM/CPU) | Negligible |
| Cost (AI tokens, etc.) | Up to about 5 × 600 characters (≈ 750 tokens) more input per turn that calls the tool, still inside Gemini's free tier. The retrieve call costs one embedding (≈ 20 tokens) |
| Dashboard / alerts | assistant-service's "Asisten AI" dashboard shows retrieve traffic; no change to the Toko dashboard |
| Docs (README, SPEC) | `ecommerce/SPEC.md` FR-16 mentions the tool (chat-service has no README) |

## 7. Risks and rollback

| Risk | Mitigation |
|---|---|
| The AI uses FAQ text for live questions (stock, an order's status) | Tool description and prompt exclude them; assistant-service routes live questions to `tools` and returns no chunks (AC6) |
| A wrong FAQ passage is quoted with confidence | Only passages above assistant-service's min score (0.62) come back; placeholders marked `PERLU DIISI PEMILIK` are never indexed |
| assistant-service down makes the bot slow | 3 s timeout, failure handled like any tool (AC5) |
| Prompt injection inside FAQ text | FAQ is written by the owner in this repo, and passages are passed as tool results (data) |

Rollback: delete the `chat-assistant-token` Secret, or remove `ASSISTANT_URL` from the Deployment, and restart chat-service. The tool disappears with no code change (AC2). Reverting the image tag also works; there is no migration.

## 8. Test plan

| Test | Type | Result |
|---|---|---|
| Tool offered only with URL + token (AC1, AC2) | Unit: `TestKnowledgeToolOnlyWithURLAndToken` | Pass |
| Request shape, bearer, 300-char cut, no customer token (AC3, AC7) | Unit: `TestKnowledgeRequestCarriesOnlyTheQuery`, `TestKnowledgeResultIsCut` | Pass |
| Empty chunks, route tools, 401, 503, 500, bad JSON, unreachable, timeout (AC4–AC6) | Unit: `TestKnowledgeAnswersWithoutPassages`, `TestKnowledgeFailuresAreToolFailures`, `TestKnowledgeTimeout` | Pass |
| Prompt rule only with the tool | Unit: `TestPromptMentionsKnowledgeOnlyWhenOffered` | Pass |
| Gemini declares the tool and reads its result in the next turn | Unit: `TestGeminiSeesKnowledgeTool` | Pass |
| Existing suite, unchanged, with `TEST_DATABASE_URL` (Claude and Gemini harness) | Unit / Integration | Pass (2026-12-23) |
| In the cluster: "Berapa lama batas waktu bayar?" answered from the FAQ (`pesanan-batas-bayar`: 15 minutes, matches order-service's `defaultPaymentWindow`) without handoff; assistant-service logged `POST /v1/retrieve` 200 in 520 ms at that moment. A stock question about a product not in the catalog was handed off honestly instead of guessed | Manual | Pass (2026-12-23) |

## 9. Deploy record

| Commit | Image tag | Deployed | Verified by |
|---|---|---|---|
| 6b477f2 | `6b477f2` | 2026-12-23 16:30 WIB | Owner, in the shop's chat, with assistant-service's request log |
