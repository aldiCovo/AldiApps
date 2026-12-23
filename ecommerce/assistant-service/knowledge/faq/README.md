# Shop FAQ (knowledge base)

The customer-facing FAQ that assistant-service indexes (SPEC FR-2). Content is in Indonesian, because customers read it.

## Format

- One file per topic. Every `## ` heading is **one question**, and it becomes one chunk in pgvector.
- The line `<!-- id: ... -->` under each heading is the chunk's stable ID. The answer's `sources` and the eval's expected sources use it, so **never change an ID**. Make a new one when a question changes meaning.
- Write the answer as the shop would say it: short, polite, addressing the customer as "Kak".
- Anything under the `> **PERLU DIISI PEMILIK**` mark is a placeholder. The indexer **skips** a question that still has this mark, so the AI never repeats a guess.

## Review status

| File | Source of the facts | Status |
|---|---|---|
| `akun.md` | user-service, `/syarat` | Draft, check wording |
| `belanja-pesanan.md` | order-service, cart-service, `/syarat` | Draft, check wording |
| `pembayaran.md` | `/syarat` (payment is simulated) | Draft, update when real payment starts |
| `pengiriman.md` | `order-service/shipping.go` | Draft. Prices are the simulated table |
| `voucher-promo.md` | order-service, catalog-service | Draft, check wording |
| `retur-tukar.md` | Nothing in the system yet | **Needs the owner's policy** |
| `produk-ukuran-perawatan.md` | `/syarat`, general care advice | **Size chart and materials needed** |
| `chat-kontak.md` | chat-service, `/syarat` | Draft, check wording |

When a fact in the system changes (shipping prices, working hours, limits), change it here in the same PR. The CR template asks this under *Docs*.
