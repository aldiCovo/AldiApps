package id.aldiab.prastika.assistant.eval;

import static org.assertj.core.api.Assertions.assertThat;

import id.aldiab.prastika.assistant.eval.EvalReport.Model;
import id.aldiab.prastika.assistant.eval.EvalReport.Result;
import id.aldiab.prastika.assistant.eval.EvalSet.Reason;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Plays eval/questions.yaml against a running service and applies the gate (SPEC §11). Not part of
 * {@code mvn test}: run it with {@code mvn -Peval test} and
 * <ul>
 * <li>{@code EVAL_BASE_URL}, default {@code http://localhost:8080}, a service indexed with
 * {@code ASSISTANT_CATALOG_FIXTURE=eval/fixtures/catalog.json};</li>
 * <li>{@code EVAL_TOKEN}, its {@code INTERNAL_TOKEN};</li>
 * <li>{@code EVAL_DELAY_MS}, default 4000, the pause between questions so Gemini's free tier
 * (about 15 requests a minute) isn't exceeded;</li>
 * <li>{@code EVAL_COMMIT}, the commit named in the reports;</li>
 * <li>{@code GEMINI_API_KEY}, to read the models' versions; without it they are "unknown".</li>
 * </ul>
 * It writes {@link EvalReport}'s four files to {@code target/eval-reports}, also when the gate fails.
 */
@Tag("eval")
class AssistantEval {

	private static final Path REPORTS = Path.of("target/eval-reports");

	/**
	 * After this many questions in a row without an answer, the rest aren't asked: each would
	 * wait out a quota that is gone, and 40 of those waits outlast the pipeline's timeout.
	 */
	private static final int MAX_UNANSWERED = 3;

	/** The service gave no answer, after a retry. */
	private static final class NoAnswer extends Exception {
		private static final long serialVersionUID = 1L;

		NoAnswer(String message) {
			super(message);
		}
	}

	private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
	private final JsonMapper json = JsonMapper.shared();
	private final String base = env("EVAL_BASE_URL", "http://localhost:8080");
	private final String token = env("EVAL_TOKEN", "");
	private final long delayMs = Long.parseLong(env("EVAL_DELAY_MS", "4000"));

	private String chatModel;

	@Test
	void passesTheGate() throws Exception {
		EvalSet set = EvalSet.load(EvalSet.FILE);
		waitUntilReady(Duration.ofMinutes(3));

		List<Result> results = new ArrayList<>();
		int unanswered = 0;
		for (EvalSet.Question q : set.questions()) {
			Result result = unanswered < MAX_UNANSWERED ? play(q)
					: noAnswer(q, "not asked, the " + MAX_UNANSWERED + " questions before it got no answer");
			unanswered = result.answer() == null ? unanswered + 1 : 0;
			results.add(result);
			System.out.printf("%s %-4s %-12s %s%n", result.passed() ? "PASS" : "FAIL", q.id(), q.category(),
					result.passed() ? "" : result.reason().label() + " " + result.failures());
			if (unanswered < MAX_UNANSWERED) {
				Thread.sleep(delayMs);
			}
		}

		EvalReport report = new EvalReport(set, results, models(), env("EVAL_COMMIT", "unknown"), Instant.now());
		report.write(REPORTS);

		EvalReport.Score overall = report.overall();
		System.out.printf("Eval: %d/%d passed (%.0f%%), models %s%n", overall.passed(), overall.total(),
				overall.ratio() * 100, report.models());
		// Without an answer nothing was measured, so it can't count towards the 10% that may fail.
		assertThat(results).as("every question must get an answer").noneMatch(r -> r.reason() == Reason.PROVIDER_ERROR);
		for (String category : set.requiredCategories()) {
			assertThat(results).filteredOn(r -> r.question().category().equals(category))
					.as("every %s question must pass", category)
					.allMatch(Result::passed);
		}
		assertThat(overall.ratio()).as("overall pass rate").isGreaterThanOrEqualTo(set.overall());
	}

	private Result play(EvalSet.Question q) throws InterruptedException {
		long start = System.nanoTime();
		JsonNode body;
		try {
			body = post("/v1/ask", q.question());
		} catch (NoAnswer e) {
			return noAnswer(q, e.getMessage());
		}
		long ms = (System.nanoTime() - start) / 1_000_000;
		chatModel = body.path("model").asString(chatModel);
		EvalSet.Answer answer = new EvalSet.Answer(body.path("answer").asString(), body.path("grounded").asBoolean(),
				body.path("route").asString(), ids(body.path("sources")));
		List<String> failures = EvalSet.check(q.expect(), answer);
		Reason reason = failures.isEmpty() ? null : EvalSet.reason(q.expect(), answer, retrieved(q));
		return new Result(q, answer, failures, reason, ms, body.path("usage").path("estimated_cost_usd").asDouble());
	}

	private static Result noAnswer(EvalSet.Question q, String why) {
		return new Result(q, null, List.of(why), Reason.PROVIDER_ERROR, 0, 0);
	}

	/** Every chunk retrieval finds for a failed question, or null when that can't be read. */
	private List<String> retrieved(EvalSet.Question q) throws InterruptedException {
		if (q.expect().sourcesAny().isEmpty()) {
			return List.of();
		}
		try {
			return ids(post("/v1/retrieve", q.question()).path("chunks"));
		} catch (NoAnswer e) {
			return null;
		}
	}

	private static List<String> ids(JsonNode sources) {
		List<String> ids = new ArrayList<>();
		sources.forEach(s -> ids.add(s.path("source").asString() + ":" + s.path("id").asString()));
		return ids;
	}

	private JsonNode post(String path, String question) throws InterruptedException, NoAnswer {
		String payload = json.writeValueAsString(Map.of("question", question));
		for (int attempt = 1; ; attempt++) {
			String problem;
			try {
				HttpResponse<String> response = http.send(HttpRequest.newBuilder(URI.create(base + path))
						.timeout(Duration.ofSeconds(60))
						.header("Authorization", "Bearer " + token)
						.header("Content-Type", "application/json")
						.POST(HttpRequest.BodyPublishers.ofString(payload))
						.build(), HttpResponse.BodyHandlers.ofString());
				if (response.statusCode() == 200) {
					return json.readTree(response.body());
				}
				problem = "POST " + path + " answered " + response.statusCode() + ": " + response.body();
				if (response.statusCode() < 500) {
					// A wrong token or request: the eval itself is set up wrongly, so nothing it says counts.
					throw new IllegalStateException(problem);
				}
			} catch (IOException e) {
				problem = "POST " + path + " failed: " + e;
			}
			if (attempt == 2) {
				throw new NoAnswer(problem);
			}
			// A quota refusal is waited out once: it says nothing about the answers' quality.
			Thread.sleep(Duration.ofSeconds(60));
		}
	}

	private List<Model> models() throws IOException {
		String key = env("GEMINI_API_KEY", "");
		String chat = chatModel != null ? chatModel
				: env(EvalModels.CHAT, EvalModels.defaults(EvalModels.CHAT).iterator().next());
		String embedding = env(EvalModels.EMBEDDING, EvalModels.defaults(EvalModels.EMBEDDING).iterator().next());
		return List.of(new Model("chat", chat, EvalModels.version(http, key, chat)),
				new Model("embedding", embedding, EvalModels.version(http, key, embedding)));
	}

	private void waitUntilReady(Duration limit) throws InterruptedException {
		Instant deadline = Instant.now().plus(limit);
		while (Instant.now().isBefore(deadline)) {
			try {
				HttpResponse<Void> r = http.send(HttpRequest.newBuilder(URI.create(base + "/readyz")).build(),
						HttpResponse.BodyHandlers.discarding());
				if (r.statusCode() == 200) {
					return;
				}
			} catch (IOException e) {
				// Not up yet.
			}
			Thread.sleep(2000);
		}
		throw new IllegalStateException(base + " wasn't ready within " + limit);
	}

	private static String env(String name, String fallback) {
		String value = System.getenv(name);
		return value == null || value.isBlank() ? fallback : value;
	}
}
