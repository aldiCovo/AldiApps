package id.aldiab.prastika.assistant.web;

import id.aldiab.prastika.assistant.answer.AnswerService;
import id.aldiab.prastika.assistant.index.IndexService;
import id.aldiab.prastika.assistant.index.IndexStateRepository;
import id.aldiab.prastika.assistant.metrics.AssistantMetrics;
import id.aldiab.prastika.assistant.retrieval.QuestionRouter.Route;
import id.aldiab.prastika.assistant.retrieval.RetrievalService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** The API under {@code /v1}. Every route needs the internal token ({@link InternalTokenFilter}). */
@RestController
public class AssistantController {

	public record RetrieveRequest(
			@NotBlank @Size(max = 1000) String question,
			@Min(1) @Max(20) Integer topK) {
	}

	public record AskRequest(@NotBlank @Size(max = 1000) String question) {
	}

	public record RetrieveResponse(String route, List<RetrievalService.Chunk> chunks) {
	}

	public record IndexResponse(Map<String, Long> documents, boolean syncing, IndexService.SyncReport lastSync) {
	}

	private final RetrievalService retrieval;
	private final AnswerService answers;
	private final IndexService index;
	private final IndexStateRepository state;
	private final AssistantMetrics metrics;

	public AssistantController(RetrievalService retrieval, AnswerService answers, IndexService index,
			IndexStateRepository state, AssistantMetrics metrics) {
		this.retrieval = retrieval;
		this.answers = answers;
		this.index = index;
		this.state = state;
		this.metrics = metrics;
	}

	/** The chunks for a question, for the chat bot's {@code search_shop_knowledge} tool (SPEC FR-4, D-5). */
	@PostMapping("/v1/retrieve")
	public RetrieveResponse retrieve(@Valid @RequestBody RetrieveRequest request) {
		RetrievalService.Result result = retrieval.retrieve(request.question().strip(), request.topK());
		String outcome = result.route() == Route.TOOLS ? "tools" : result.chunks().isEmpty() ? "ungrounded" : "grounded";
		metrics.request("retrieve", outcome);
		return new RetrieveResponse(result.route().label(), result.chunks());
	}

	/** A full answer from the chunks, for the eval, the demo and other callers (SPEC FR-5). */
	@PostMapping("/v1/ask")
	public AnswerService.Answer ask(@Valid @RequestBody AskRequest request) {
		return answers.ask(request.question().strip());
	}

	@GetMapping("/v1/index")
	public IndexResponse index() {
		return new IndexResponse(state.countBySource(), index.isRunning(), index.lastReport());
	}

	/** Embeds everything again in the background (SPEC FR-9). */
	@PostMapping("/v1/reindex")
	public ResponseEntity<Map<String, String>> reindex() {
		if (index.isRunning()) {
			return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("error", "a sync is already running"));
		}
		Thread.ofVirtual().name("reindex").start(() -> index.sync(true));
		return ResponseEntity.accepted().body(Map.of("status", "started"));
	}
}
