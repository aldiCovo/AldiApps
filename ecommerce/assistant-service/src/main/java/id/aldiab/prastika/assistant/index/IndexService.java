package id.aldiab.prastika.assistant.index;

import id.aldiab.prastika.assistant.catalog.Catalog;
import id.aldiab.prastika.assistant.config.AssistantProperties;
import id.aldiab.prastika.assistant.knowledge.FaqParser;
import id.aldiab.prastika.assistant.knowledge.KnowledgeDocument;
import id.aldiab.prastika.assistant.knowledge.KnowledgeDocument.Source;
import id.aldiab.prastika.assistant.knowledge.ProductDocuments;
import id.aldiab.prastika.assistant.metrics.AssistantMetrics;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/**
 * Keeps the vector store in step with the catalog and the FAQ (SPEC FR-1 to FR-3). A sync embeds
 * only documents whose hash changed, and removes documents whose source is gone. A source that
 * can't be read keeps its last index: a catalog outage never empties the products.
 */
@Service
public class IndexService {

	private static final Logger log = LoggerFactory.getLogger(IndexService.class);
	/** Documents per call to the embedding model, which takes at most 100. */
	static final int BATCH = 50;
	/** How soon a sync that failed, or left a source out, is tried again (BUG-001). */
	static final Duration RETRY = Duration.ofMinutes(1);

	/** What one sync did, for the log and {@code GET /v1/index}. */
	public record SyncReport(Instant finishedAt, int embedded, int removed, int unchanged,
			List<String> faqSkipped, List<String> failedSources) {
	}

	private final Catalog catalog;
	private final VectorStore vectors;
	private final IndexStateRepository state;
	private final AssistantMetrics metrics;
	private final AssistantProperties properties;
	private final Clock clock;
	private final AtomicBoolean running = new AtomicBoolean();
	private final AtomicReference<SyncReport> last = new AtomicReference<>();
	/** When the scheduler runs the next sync: at once after startup. */
	private volatile Instant nextSyncAt = Instant.MIN;

	public IndexService(Catalog catalog, VectorStore vectors, IndexStateRepository state,
			AssistantMetrics metrics, AssistantProperties properties, Clock clock) {
		this.catalog = catalog;
		this.vectors = vectors;
		this.state = state;
		this.metrics = metrics;
		this.properties = properties;
		this.clock = clock;
	}

	/**
	 * Checks every 30 seconds whether a sync is due: at startup, {@code assistant.sync-interval}
	 * after a full sync, and {@link #RETRY} after one that failed or left a source out. Before
	 * BUG-001 a failed first sync kept the service unready for the whole interval.
	 */
	@Scheduled(initialDelay = 0, fixedDelay = 30_000)
	public void scheduledSync() {
		if (!clock.instant().isBefore(nextSyncAt)) {
			try {
				sync(false);
			} catch (RuntimeException e) {
				// sync() logged it and set the retry; a stack trace per minute adds nothing.
			}
		}
	}

	/** When the scheduler will run the next sync. */
	public Instant nextSyncAt() {
		return nextSyncAt;
	}

	/**
	 * Runs one sync, unless one is already running. {@code force} embeds every document again,
	 * for example after changing the embedding model.
	 *
	 * @return the report, or null when another sync was running
	 */
	public SyncReport sync(boolean force) {
		if (!running.compareAndSet(false, true)) {
			return null;
		}
		try {
			SyncReport report = doSync(force);
			last.set(report);
			nextSyncAt = clock.instant().plus(report.failedSources().isEmpty() ? properties.syncInterval() : RETRY);
			return report;
		} catch (RuntimeException e) {
			metrics.syncFailed("index");
			nextSyncAt = clock.instant().plus(RETRY);
			log.error("index sync failed, retrying in {}s: {}", RETRY.toSeconds(), e.toString());
			throw e;
		} finally {
			running.set(false);
		}
	}

	public boolean isRunning() {
		return running.get();
	}

	/** The last sync that reached the vector store, or null before the first one. */
	public SyncReport lastReport() {
		return last.get();
	}

	/** Ready once a sync has finished: before that, retrieval would answer from an empty index. */
	public boolean ready() {
		return last.get() != null;
	}

	private SyncReport doSync(boolean force) {
		List<KnowledgeDocument> wanted = new ArrayList<>();
		Set<Source> loaded = EnumSet.noneOf(Source.class);
		List<String> failed = new ArrayList<>();
		List<String> faqSkipped = List.of();

		try {
			FaqParser.Result faq = FaqParser.parseDirectory(properties.faqDir());
			wanted.addAll(faq.documents());
			faqSkipped = faq.skipped();
			loaded.add(Source.FAQ);
		} catch (RuntimeException e) {
			log.error("can't read the FAQ from {}", properties.faqDir(), e);
			failed.add(Source.FAQ.label());
			metrics.syncFailed(Source.FAQ.label());
		}
		try {
			Map<Long, String> categories = catalog.categoryNames();
			wanted.addAll(ProductDocuments.of(catalog.products(), categories));
			loaded.add(Source.PRODUCT);
		} catch (RuntimeException e) {
			log.error("can't read products from catalog-service: {}", e.toString());
			failed.add(Source.PRODUCT.label());
			metrics.syncFailed(Source.PRODUCT.label());
		}

		Map<String, IndexStateRepository.Entry> existing = state.all();
		List<KnowledgeDocument> changed = wanted.stream()
				.filter(d -> force || !existing.containsKey(d.key()) || !existing.get(d.key()).hash().equals(d.hash()))
				.toList();
		Set<String> wantedKeys = new HashSet<>(wanted.stream().map(KnowledgeDocument::key).toList());
		List<Map.Entry<String, IndexStateRepository.Entry>> gone = existing.entrySet().stream()
				.filter(e -> !wantedKeys.contains(e.getKey()))
				.filter(e -> loaded.stream().anyMatch(s -> s.label().equals(e.getValue().source())))
				.toList();

		for (int i = 0; i < changed.size(); i += BATCH) {
			List<KnowledgeDocument> batch = changed.subList(i, Math.min(i + BATCH, changed.size()));
			vectors.add(batch.stream().map(IndexService::toDocument).toList());
			batch.forEach(state::upsert);
		}
		if (!gone.isEmpty()) {
			vectors.delete(gone.stream().map(e -> e.getValue().documentId().toString()).toList());
			state.delete(gone.stream().map(Map.Entry::getKey).toList());
		}

		Instant now = clock.instant();
		if (failed.isEmpty()) {
			metrics.indexed(state.countBySource(), now);
		}
		SyncReport report = new SyncReport(now, changed.size(), gone.size(), wanted.size() - changed.size(),
				faqSkipped, failed);
		log.atInfo()
				.addKeyValue("embedded", report.embedded())
				.addKeyValue("removed", report.removed())
				.addKeyValue("unchanged", report.unchanged())
				.addKeyValue("faq_skipped", report.faqSkipped().size())
				.addKeyValue("failed_sources", String.join(",", report.failedSources()))
				.log("index synced");
		return report;
	}

	static Document toDocument(KnowledgeDocument d) {
		return Document.builder()
				.id(d.documentId().toString())
				.text(d.text())
				.metadata(Map.of(
						"source", d.source().label(),
						"source_id", d.sourceId(),
						"title", d.title(),
						"hash", d.hash()))
				.build();
	}
}
