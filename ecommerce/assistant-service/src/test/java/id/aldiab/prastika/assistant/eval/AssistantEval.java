package id.aldiab.prastika.assistant.eval;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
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
 * (about 15 requests a minute) isn't exceeded.</li>
 * </ul>
 * It writes {@code target/eval-reports/TEST-assistant-eval.xml} (JUnit, one case per question, for
 * Jenkins) and {@code target/eval-reports/eval-report.md}.
 */
@Tag("eval")
class AssistantEval {

	private static final Path REPORTS = Path.of("target/eval-reports");

	record Result(EvalSet.Question question, EvalSet.Answer answer, List<String> failures, long ms, double cost) {
		boolean passed() {
			return failures.isEmpty();
		}
	}

	private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
	private final JsonMapper json = JsonMapper.builder().build();
	private final String base = env("EVAL_BASE_URL", "http://localhost:8080");
	private final String token = env("EVAL_TOKEN", "");
	private final long delayMs = Long.parseLong(env("EVAL_DELAY_MS", "4000"));

	@Test
	void passesTheGate() throws Exception {
		EvalSet set = EvalSet.load(EvalSet.FILE);
		waitUntilReady(Duration.ofMinutes(3));

		List<Result> results = new ArrayList<>();
		for (EvalSet.Question q : set.questions()) {
			long start = System.nanoTime();
			JsonNode body = ask(q.question());
			long ms = (System.nanoTime() - start) / 1_000_000;
			List<String> sources = new ArrayList<>();
			body.path("sources").forEach(s -> sources.add(s.path("source").asString() + ":" + s.path("id").asString()));
			EvalSet.Answer answer = new EvalSet.Answer(body.path("answer").asString(), body.path("grounded").asBoolean(),
					body.path("route").asString(), sources);
			Result result = new Result(q, answer, EvalSet.check(q.expect(), answer), ms,
					body.path("usage").path("estimated_cost_usd").asDouble());
			results.add(result);
			System.out.printf("%s %-4s %-12s %s%n", result.passed() ? "PASS" : "FAIL", q.id(), q.category(),
					result.passed() ? "" : result.failures());
			Thread.sleep(delayMs);
		}

		Files.createDirectories(REPORTS);
		Files.writeString(REPORTS.resolve("TEST-assistant-eval.xml"), junitXml(results), StandardCharsets.UTF_8);
		Files.writeString(REPORTS.resolve("eval-report.md"), markdown(set, results), StandardCharsets.UTF_8);

		long passed = results.stream().filter(Result::passed).count();
		double rate = (double) passed / results.size();
		System.out.printf("Eval: %d/%d passed (%.0f%%)%n", passed, results.size(), rate * 100);
		for (String category : set.requiredCategories()) {
			assertThat(results).filteredOn(r -> r.question().category().equals(category))
					.as("every %s question must pass", category)
					.allMatch(Result::passed);
		}
		assertThat(rate).as("overall pass rate").isGreaterThanOrEqualTo(set.overall());
	}

	private JsonNode ask(String question) throws IOException, InterruptedException {
		String payload = json.writeValueAsString(Map.of("question", question));
		for (int attempt = 1; ; attempt++) {
			HttpResponse<String> response = http.send(HttpRequest.newBuilder(URI.create(base + "/v1/ask"))
					.timeout(Duration.ofSeconds(60))
					.header("Authorization", "Bearer " + token)
					.header("Content-Type", "application/json")
					.POST(HttpRequest.BodyPublishers.ofString(payload))
					.build(), HttpResponse.BodyHandlers.ofString());
			// A quota refusal is waited out once: it says nothing about the answers' quality.
			if (response.statusCode() == 503 && attempt == 1) {
				Thread.sleep(Duration.ofSeconds(60));
				continue;
			}
			if (response.statusCode() != 200) {
				throw new IllegalStateException("POST /v1/ask answered " + response.statusCode() + ": " + response.body());
			}
			return json.readTree(response.body());
		}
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

	static String junitXml(List<Result> results) {
		long failures = results.stream().filter(r -> !r.passed()).count();
		double seconds = results.stream().mapToLong(Result::ms).sum() / 1000.0;
		StringBuilder b = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
		b.append(String.format(Locale.ROOT, "<testsuite name=\"assistant-eval\" tests=\"%d\" failures=\"%d\" errors=\"0\" skipped=\"0\" time=\"%.3f\">%n",
				results.size(), failures, seconds));
		for (Result r : results) {
			b.append(String.format(Locale.ROOT, "  <testcase classname=\"eval.%s\" name=\"%s %s\" time=\"%.3f\"",
					r.question().category(), r.question().id(), xml(r.question().question()), r.ms() / 1000.0));
			if (r.passed()) {
				b.append("/>\n");
			} else {
				b.append(">\n    <failure message=\"").append(xml(String.join("; ", r.failures()))).append("\">")
						.append(xml(r.answer().answer())).append("</failure>\n  </testcase>\n");
			}
		}
		return b.append("</testsuite>\n").toString();
	}

	static String markdown(EvalSet set, List<Result> results) {
		Map<String, int[]> byCategory = new LinkedHashMap<>();
		for (Result r : results) {
			int[] counts = byCategory.computeIfAbsent(r.question().category(), c -> new int[2]);
			counts[1]++;
			if (r.passed()) {
				counts[0]++;
			}
		}
		long passed = results.stream().filter(Result::passed).count();
		long[] latencies = results.stream().mapToLong(Result::ms).sorted().toArray();
		double cost = results.stream().mapToDouble(Result::cost).sum();
		StringBuilder b = new StringBuilder("# Eval report\n\n");
		b.append(String.format(Locale.ROOT, "**%d/%d passed (%.0f%%)**, gate %.0f%% overall and 100%% for %s. ",
				passed, results.size(), 100.0 * passed / results.size(), set.overall() * 100,
				String.join(", ", set.requiredCategories())));
		b.append(String.format(Locale.ROOT, "Latency p50 %d ms, p95 %d ms. Estimated cost $%.6f.%n%n",
				latencies[latencies.length / 2], latencies[(int) Math.ceil(latencies.length * 0.95) - 1], cost));
		b.append("| Category | Passed |\n|---|---|\n");
		byCategory.forEach((c, n) -> b.append("| ").append(c).append(" | ").append(n[0]).append('/').append(n[1]).append(" |\n"));
		b.append("\n| Id | Result | Question | Answer | Why |\n|---|---|---|---|---|\n");
		for (Result r : results) {
			b.append("| ").append(r.question().id()).append(" | ").append(r.passed() ? "pass" : "**fail**").append(" | ")
					.append(cell(r.question().question())).append(" | ").append(cell(r.answer().answer())).append(" | ")
					.append(cell(String.join("; ", r.failures()))).append(" |\n");
		}
		return b.toString();
	}

	private static String cell(String s) {
		return s == null ? "" : s.replace("|", "\\|").replace("\n", " ");
	}

	private static String xml(String s) {
		return s == null ? "" : s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
	}

	private static String env(String name, String fallback) {
		String value = System.getenv(name);
		return value == null || value.isBlank() ? fallback : value;
	}
}
