package id.aldiab.prastika.assistant.index;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import id.aldiab.prastika.assistant.catalog.Catalog;
import id.aldiab.prastika.assistant.catalog.Product;
import id.aldiab.prastika.assistant.config.AssistantProperties;
import id.aldiab.prastika.assistant.knowledge.KnowledgeDocument;
import id.aldiab.prastika.assistant.metrics.AssistantMetrics;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.VectorStore;

class IndexServiceTest {

	@TempDir
	Path faqDir;

	private final VectorStore vectors = mock(VectorStore.class);
	private final MemoryState state = new MemoryState();
	private final FakeCatalog catalog = new FakeCatalog();
	private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
	private IndexService index;

	@BeforeEach
	void setUp() throws IOException {
		Files.writeString(faqDir.resolve("kirim.md"), """
				## Kurir apa saja?
				<!-- id: kirim-kurir -->
				JNE, J&T, atau SiCepat.
				""");
		AssistantProperties properties = new AssistantProperties("0123456789abcdef0123456789abcdef", "http://catalog",
				null, faqDir, 4, 0.55, Duration.ofMinutes(15), null, null);
		index = new IndexService(catalog, vectors, state, new AssistantMetrics(registry), properties,
				Clock.fixed(Instant.parse("2026-12-23T10:00:00Z"), ZoneOffset.UTC));
	}

	@Test
	void embedsOnlyWhatChangedAndRemovesWhatIsGone() {
		catalog.products = List.of(product(1, "Gamis Alya"), product(2, "Blouse Rara"));

		IndexService.SyncReport first = index.sync(false);
		assertThat(first.embedded()).isEqualTo(3);
		assertThat(state.rows).containsOnlyKeys("faq:kirim-kurir", "product:1", "product:2");
		assertThat(index.ready()).isTrue();

		IndexService.SyncReport same = index.sync(false);
		assertThat(same.embedded()).isZero();
		assertThat(same.unchanged()).isEqualTo(3);

		catalog.products = List.of(product(1, "Gamis Alya Baru"));
		IndexService.SyncReport changed = index.sync(false);
		assertThat(changed.embedded()).isEqualTo(1);
		assertThat(changed.removed()).isEqualTo(1);
		assertThat(state.rows).containsOnlyKeys("faq:kirim-kurir", "product:1");

		@SuppressWarnings("unchecked")
		ArgumentCaptor<List<String>> deleted = ArgumentCaptor.forClass(List.class);
		verify(vectors).delete(deleted.capture());
		assertThat(deleted.getValue()).containsExactly(
				new KnowledgeDocument(KnowledgeDocument.Source.PRODUCT, "2", "", "").documentId().toString());
		assertThat(registry.get("assistant.index.documents").tag("source", "product").gauge().value()).isEqualTo(1);
		assertThat(registry.get("assistant.index.last.success.timestamp.seconds").gauge().value())
				.isEqualTo(Instant.parse("2026-12-23T10:00:00Z").getEpochSecond());
	}

	@Test
	void keepsTheProductsWhenTheCatalogIsDown() {
		catalog.products = List.of(product(1, "Gamis Alya"));
		index.sync(false);

		catalog.down = true;
		IndexService.SyncReport report = index.sync(false);

		assertThat(report.failedSources()).containsExactly("product");
		assertThat(report.removed()).isZero();
		assertThat(state.rows).containsKey("product:1");
		verify(vectors, never()).delete(anyList());
		assertThat(registry.get("assistant.index.sync.failures").tag("source", "product").counter().count()).isEqualTo(1);
	}

	@Test
	void forceEmbedsEverythingAgain() {
		catalog.products = List.of(product(1, "Gamis Alya"));
		index.sync(false);

		assertThat(index.sync(true).embedded()).isEqualTo(2);
	}

	@Test
	void storesTheMetadataRetrievalNeeds() {
		Document d = IndexService.toDocument(new KnowledgeDocument(KnowledgeDocument.Source.FAQ, "kirim-kurir",
				"Kurir apa saja?", "Kurir apa saja?\nJNE."));

		assertThat(d.getMetadata()).containsEntry("source", "faq").containsEntry("source_id", "kirim-kurir")
				.containsEntry("title", "Kurir apa saja?");
	}

	private static Product product(long id, String name) {
		return new Product(id, null, name, "", 100000, 100000, null, List.of(new Product.Variant("M", "Hitam")));
	}

	/** index_state in memory. */
	static class MemoryState extends IndexStateRepository {
		final Map<String, Entry> rows = new HashMap<>();

		MemoryState() {
			super(null);
		}

		@Override
		public Map<String, Entry> all() {
			return new HashMap<>(rows);
		}

		@Override
		public void upsert(KnowledgeDocument d) {
			rows.put(d.key(), new Entry(d.source().label(), d.documentId(), d.hash()));
		}

		@Override
		public void delete(List<String> keys) {
			keys.forEach(rows::remove);
		}

		@Override
		public Map<String, Long> countBySource() {
			Map<String, Long> out = new HashMap<>();
			rows.values().forEach(e -> out.merge(e.source(), 1L, Long::sum));
			return out;
		}
	}

	static class FakeCatalog implements Catalog {
		List<Product> products = new ArrayList<>();
		boolean down;

		@Override
		public List<Product> products() {
			if (down) {
				throw new IllegalStateException("catalog-service is down");
			}
			return products;
		}

		@Override
		public Map<Long, String> categoryNames() {
			if (down) {
				throw new IllegalStateException("catalog-service is down");
			}
			return Map.of();
		}
	}

	/** BUG-001: a failed sync is tried again in a minute, not after the whole interval. */
	@Test
	void retriesSoonAfterAFailedSync() {
		MutableClock clock = new MutableClock(Instant.parse("2026-12-23T10:00:00Z"));
		IndexService retrying = new IndexService(catalog, vectors, state, new AssistantMetrics(registry),
				new AssistantProperties("0123456789abcdef0123456789abcdef", "http://catalog", null, faqDir, 4, 0.55,
						Duration.ofMinutes(15), null, null),
				clock);
		org.mockito.Mockito.doThrow(new IllegalStateException("UnknownHostException"))
				.doNothing()
				.when(vectors).add(anyList());

		retrying.scheduledSync();
		assertThat(retrying.ready()).isFalse();
		assertThat(retrying.nextSyncAt()).isEqualTo(clock.instant().plus(IndexService.RETRY));

		clock.advance(Duration.ofSeconds(30));
		retrying.scheduledSync();
		verify(vectors, org.mockito.Mockito.times(1)).add(anyList());

		clock.advance(Duration.ofSeconds(30));
		retrying.scheduledSync();
		assertThat(retrying.ready()).isTrue();
		assertThat(retrying.nextSyncAt()).isEqualTo(clock.instant().plus(Duration.ofMinutes(15)));
	}

	/** A source that can't be read is tried again soon too, while the rest is indexed. */
	@Test
	void retriesSoonWhenASourceFailed() {
		MutableClock clock = new MutableClock(Instant.parse("2026-12-23T10:00:00Z"));
		IndexService retrying = new IndexService(catalog, vectors, state, new AssistantMetrics(registry),
				new AssistantProperties("0123456789abcdef0123456789abcdef", "http://catalog", null, faqDir, 4, 0.55,
						Duration.ofMinutes(15), null, null),
				clock);
		catalog.down = true;

		retrying.scheduledSync();
		assertThat(retrying.ready()).isTrue();
		assertThat(retrying.lastReport().failedSources()).containsExactly("product");
		assertThat(retrying.nextSyncAt()).isEqualTo(clock.instant().plus(IndexService.RETRY));
	}

	static final class MutableClock extends Clock {
		private Instant now;

		MutableClock(Instant now) {
			this.now = now;
		}

		void advance(Duration by) {
			now = now.plus(by);
		}

		@Override
		public Instant instant() {
			return now;
		}

		@Override
		public java.time.ZoneId getZone() {
			return ZoneOffset.UTC;
		}

		@Override
		public Clock withZone(java.time.ZoneId zone) {
			return this;
		}
	}

}
