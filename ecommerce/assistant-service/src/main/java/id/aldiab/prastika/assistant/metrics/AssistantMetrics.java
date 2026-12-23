package id.aldiab.prastika.assistant.metrics;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.DistributionSummary;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.stereotype.Component;

/**
 * The service's own metrics (SPEC §10). Names follow Prometheus rules: Micrometer adds
 * {@code _total} to counters, so {@code assistant.requests} is scraped as
 * {@code assistant_requests_total}.
 */
@Component
public class AssistantMetrics {

	private final MeterRegistry registry;
	private final DistributionSummary topScore;
	private final AtomicLong lastSuccess = new AtomicLong();
	private final Map<String, AtomicLong> documents = new ConcurrentHashMap<>();

	public AssistantMetrics(MeterRegistry registry) {
		this.registry = registry;
		this.topScore = DistributionSummary.builder("assistant.retrieval.top.score")
				.description("Best similarity per question; drift in what customers ask shows here")
				.serviceLevelObjectives(0.3, 0.4, 0.5, 0.55, 0.6, 0.7, 0.8, 0.9)
				.register(registry);
		Gauge.builder("assistant.index.last.success.timestamp.seconds", lastSuccess, AtomicLong::get)
				.description("When the index last synced without errors")
				.register(registry);
		for (String source : new String[] { "product", "faq" }) {
			documents(source);
		}
	}

	/** One answered request: outcome is grounded, ungrounded, tools or error. */
	public void request(String endpoint, String outcome) {
		Counter.builder("assistant.requests")
				.description("Requests by endpoint and outcome")
				.tags("endpoint", endpoint, "outcome", outcome)
				.register(registry)
				.increment();
	}

	/** Estimated USD of one answer, at paid-tier prices (SPEC NFR-6). */
	public void cost(String model, double usd) {
		Counter.builder("assistant.estimated.cost.usd")
				.description("Estimated spend in USD at Gemini's paid-tier prices")
				.tag("gen_ai_request_model", model)
				.register(registry)
				.increment(usd);
	}

	/** A refusal or failure from the AI provider: reason is quota, timeout or other. */
	public void llmError(String reason) {
		Counter.builder("assistant.llm.errors")
				.description("Failed calls to the AI provider")
				.tag("reason", reason)
				.register(registry)
				.increment();
	}

	public void topScore(double score) {
		topScore.record(score);
	}

	public void indexed(Map<String, Long> countBySource, Instant at) {
		documents.forEach((source, value) -> value.set(countBySource.getOrDefault(source, 0L)));
		countBySource.forEach((source, n) -> documents(source).set(n));
		lastSuccess.set(at.getEpochSecond());
	}

	public void syncFailed(String source) {
		Counter.builder("assistant.index.sync.failures")
				.description("Syncs that couldn't read a source or write the index")
				.tag("source", source)
				.register(registry)
				.increment();
	}

	private AtomicLong documents(String source) {
		return documents.computeIfAbsent(source, s -> {
			AtomicLong value = new AtomicLong();
			Gauge.builder("assistant.index.documents", value, AtomicLong::get)
					.description("Documents in the index")
					.tag("source", s)
					.register(registry);
			return value;
		});
	}
}
