package id.aldiab.prastika.assistant.knowledge;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.UUID;

/**
 * One chunk the assistant can retrieve: a product or a FAQ question.
 *
 * @param source {@code product} or {@code faq}
 * @param sourceId stable id within the source: the product id, or the FAQ's {@code <!-- id -->}
 * @param title what a person would call it: the product's name or the question
 * @param text what gets embedded and handed to the model
 */
public record KnowledgeDocument(Source source, String sourceId, String title, String text) {

	public enum Source {
		PRODUCT, FAQ;

		public String label() {
			return name().toLowerCase();
		}
	}

	/** {@code product:12} or {@code faq:kirim-ongkir}: unique across sources. */
	public String key() {
		return source.label() + ":" + sourceId;
	}

	/** The vector store's id. pgvector's table wants a UUID, so it is derived from the key. */
	public UUID documentId() {
		return UUID.nameUUIDFromBytes(key().getBytes(StandardCharsets.UTF_8));
	}

	/** SHA-256 of what is embedded: a document is embedded again only when this changes. */
	public String hash() {
		try {
			MessageDigest digest = MessageDigest.getInstance("SHA-256");
			digest.update(title.getBytes(StandardCharsets.UTF_8));
			digest.update((byte) 0);
			digest.update(text.getBytes(StandardCharsets.UTF_8));
			return HexFormat.of().formatHex(digest.digest());
		} catch (NoSuchAlgorithmException e) {
			throw new IllegalStateException("SHA-256 is always available", e);
		}
	}
}
