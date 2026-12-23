package id.aldiab.prastika.assistant.retrieval;

import id.aldiab.prastika.assistant.config.AssistantProperties;
import id.aldiab.prastika.assistant.metrics.AssistantMetrics;
import id.aldiab.prastika.assistant.retrieval.QuestionRouter.Route;
import java.util.List;
import java.util.Map;
import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

/** Finds the chunks that answer a question (SPEC FR-4). No chat model is called. */
@Service
public class RetrievalService {

	/** One retrieved chunk, as {@code POST /v1/retrieve} answers it. */
	public record Chunk(String source, String id, String title, String text, double score) {
	}

	/**
	 * @param route where the question belongs: {@code tools} means the bot's live tools, and
	 *        then no chunks are searched
	 * @param chunks the chunks at or above the threshold, best first
	 * @param topScore the best similarity found, even below the threshold; 0 when nothing was searched
	 */
	public record Result(Route route, List<Chunk> chunks, double topScore) {
	}

	private final VectorStore vectors;
	private final AssistantProperties properties;
	private final AssistantMetrics metrics;

	public RetrievalService(VectorStore vectors, AssistantProperties properties, AssistantMetrics metrics) {
		this.vectors = vectors;
		this.properties = properties;
		this.metrics = metrics;
	}

	public Result retrieve(String question, Integer topK) {
		if (QuestionRouter.route(question) == Route.TOOLS) {
			return new Result(Route.TOOLS, List.of(), 0);
		}
		int k = topK == null ? properties.topK() : topK;
		// Searched without a threshold, so the best score is known and recorded even when it is
		// too low: that is how a drift in what customers ask shows on the dashboard.
		List<Document> found = vectors.similaritySearch(SearchRequest.builder().query(question).topK(k).build());
		double top = found.stream().mapToDouble(RetrievalService::score).max().orElse(0);
		metrics.topScore(top);
		List<Chunk> chunks = found.stream()
				.filter(d -> score(d) >= properties.minScore())
				.map(RetrievalService::toChunk)
				.toList();
		return new Result(Route.KNOWLEDGE, chunks, top);
	}

	private static double score(Document d) {
		return d.getScore() == null ? 0 : d.getScore();
	}

	private static Chunk toChunk(Document d) {
		Map<String, Object> meta = d.getMetadata();
		return new Chunk(
				String.valueOf(meta.get("source")),
				String.valueOf(meta.get("source_id")),
				String.valueOf(meta.get("title")),
				d.getText(),
				Math.round(score(d) * 1000) / 1000.0);
	}
}
