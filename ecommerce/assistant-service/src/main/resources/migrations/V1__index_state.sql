-- What is in the vector store, so a sync only embeds documents whose content changed and
-- removes the ones whose source is gone. Spring AI's vector_store table holds the vectors.
CREATE TABLE index_state (
    key         text        PRIMARY KEY,        -- product:12, faq:kirim-ongkir
    source      text        NOT NULL,           -- product, faq
    document_id uuid        NOT NULL UNIQUE,    -- vector_store.id
    hash        text        NOT NULL,           -- SHA-256 of title + text
    updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX index_state_source ON index_state (source);
