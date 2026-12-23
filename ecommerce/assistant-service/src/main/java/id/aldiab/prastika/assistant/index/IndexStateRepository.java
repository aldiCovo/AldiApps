package id.aldiab.prastika.assistant.index;

import id.aldiab.prastika.assistant.knowledge.KnowledgeDocument;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/** The {@code index_state} table: which documents are embedded, and with which content hash. */
@Repository
public class IndexStateRepository {

	/** One row: the vector's id and the hash it was embedded with. */
	public record Entry(String source, UUID documentId, String hash) {
	}

	private final JdbcClient jdbc;

	public IndexStateRepository(JdbcClient jdbc) {
		this.jdbc = jdbc;
	}

	/** Every row, by key. */
	public Map<String, Entry> all() {
		Map<String, Entry> out = new HashMap<>();
		jdbc.sql("SELECT key, source, document_id, hash FROM index_state")
				.query((rs, n) -> {
					out.put(rs.getString("key"),
							new Entry(rs.getString("source"), rs.getObject("document_id", UUID.class), rs.getString("hash")));
					return null;
				})
				.list();
		return out;
	}

	public void upsert(KnowledgeDocument document) {
		jdbc.sql("""
				INSERT INTO index_state (key, source, document_id, hash, updated_at)
				VALUES (:key, :source, :id, :hash, now())
				ON CONFLICT (key) DO UPDATE SET hash = EXCLUDED.hash, updated_at = now()
				""")
				.param("key", document.key())
				.param("source", document.source().label())
				.param("id", document.documentId())
				.param("hash", document.hash())
				.update();
	}

	public void delete(List<String> keys) {
		if (keys.isEmpty()) {
			return;
		}
		jdbc.sql("DELETE FROM index_state WHERE key IN (:keys)").param("keys", keys).update();
	}

	/** Documents per source, for {@code GET /v1/index} and the gauge. */
	public Map<String, Long> countBySource() {
		Map<String, Long> out = new HashMap<>();
		jdbc.sql("SELECT source, count(*) AS n FROM index_state GROUP BY source")
				.query((rs, n) -> out.put(rs.getString("source"), rs.getLong("n")))
				.list();
		return out;
	}

	/** Whether the database answers, for {@code /readyz}. */
	public boolean ping() {
		return jdbc.sql("SELECT 1").query(Integer.class).single() == 1;
	}
}
