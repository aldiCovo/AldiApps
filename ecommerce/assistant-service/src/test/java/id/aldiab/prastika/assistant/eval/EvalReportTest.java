package id.aldiab.prastika.assistant.eval;

import static org.assertj.core.api.Assertions.assertThat;

import id.aldiab.prastika.assistant.eval.EvalReport.Model;
import id.aldiab.prastika.assistant.eval.EvalReport.Result;
import id.aldiab.prastika.assistant.eval.EvalSet.Reason;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** The eval's reports from a made-up run, without a service or a model. */
class EvalReportTest {

	private static final EvalSet.Expect ANY = new EvalSet.Expect(null, null, List.of(), List.of(), List.of(), List.of());

	private final EvalReport report = new EvalReport(new EvalSet(0.9, List.of("unanswerable"), List.of()), List.of(
			result("p01", "product", null, 1000, 0.0002),
			result("p02", "product", Reason.RETRIEVAL_MISS, 3000, 0.0002),
			result("u01", "unanswerable", null, 500, 0.0001),
			new Result(new EvalSet.Question("f01", "faq", "Kurir \"apa\" | saja?", ANY), null,
					List.of("POST /v1/ask answered 503: {\"error\":\"quota\"}"), Reason.PROVIDER_ERROR, 0, 0)),
			List.of(new Model("chat", "gemini-test", "test-07-2026"), new Model("embedding", "embed-test", "unknown")),
			"abc1234", Instant.parse("2026-12-28T10:00:00Z"));

	@Test
	void summaryHoldsScoresReasonsAndModels() {
		JsonNode json = JsonMapper.shared().readTree(report.summaryJson());

		assertThat(json.path("commit").asString()).isEqualTo("abc1234");
		assertThat(json.path("finished_at").asString()).isEqualTo("2026-12-28T10:00:00Z");
		assertThat(json.at("/models/chat/version").asString()).isEqualTo("test-07-2026");
		assertThat(json.at("/models/embedding/version").asString()).isEqualTo("unknown");
		assertThat(json.at("/overall/score").asDouble()).isEqualTo(0.5);
		assertThat(json.at("/categories/product/passed").asInt()).isEqualTo(1);
		assertThat(json.at("/categories/product/total").asInt()).isEqualTo(2);
		assertThat(json.at("/failures_by_reason/retrieval_miss").asInt()).isEqualTo(1);
		assertThat(json.at("/failures_by_reason/generation_miss").asInt()).isZero();
		// The unanswered question has no latency to count.
		assertThat(json.at("/latency_ms/p50").asLong()).isEqualTo(1000);
		assertThat(json.at("/latency_ms/p95").asLong()).isEqualTo(3000);
		assertThat(json.at("/estimated_cost_usd").asDouble()).isEqualTo(0.0005);
		assertThat(json.at("/failed/0/id").asString()).isEqualTo("p02");
		assertThat(json.at("/failed/1/reason").asString()).isEqualTo("provider_error");
	}

	@Test
	void metricsAreInPrometheusFormat() {
		assertThat(report.metrics()).endsWith("\n").doesNotContain("abc1234").contains(
				"assistant_eval_overall_score 0.5\n",
				"# TYPE assistant_eval_score gauge\n",
				"assistant_eval_score{category=\"product\"} 0.5\n",
				"assistant_eval_score{category=\"faq\"} 0.0\n",
				"assistant_eval_questions{category=\"product\"} 2.0\n",
				"assistant_eval_failures{reason=\"provider_error\"} 1.0\n",
				"assistant_eval_failures{reason=\"route_miss\"} 0.0\n",
				"assistant_eval_latency_seconds{quantile=\"0.95\"} 3.0\n",
				"assistant_eval_model_info{operation=\"chat\",model=\"gemini-test\",version=\"test-07-2026\"} 1.0\n",
				"assistant_eval_last_run_timestamp_seconds " + (double) report.finished().getEpochSecond() + "\n");
	}

	@Test
	void junitAndMarkdownNameTheReason() {
		assertThat(report.junitXml())
				.contains("tests=\"4\" failures=\"2\"")
				.contains("classname=\"eval.product\" name=\"p02 ")
				.contains("<failure type=\"retrieval_miss\" message=\"retrieval_miss: missing it\">")
				.contains("message=\"provider_error: POST /v1/ask answered 503: {&quot;error&quot;:&quot;quota&quot;}\"");
		assertThat(report.markdown())
				.contains("**2/4 passed (50%)**")
				.contains("| chat | gemini-test | test-07-2026 |")
				.contains("| provider_error | 1 |")
				.contains("Kurir \"apa\" \\| saja?")
				.contains("| retrieval_miss: missing it |");
	}

	@Test
	void writesAllFourFilesEvenWithoutASingleAnswer(@TempDir Path folder) throws Exception {
		EvalReport none = new EvalReport(report.set(), report.results().subList(3, 4), report.models(), "abc1234",
				report.finished());

		none.write(folder);

		try (var files = Files.list(folder)) {
			assertThat(files.map(f -> f.getFileName().toString())).containsExactlyInAnyOrder("TEST-assistant-eval.xml",
					"eval-report.md", "eval-summary.json", "eval-metrics.prom");
		}
		assertThat(none.latencyMs(0.95)).isZero();
	}

	private static Result result(String id, String category, Reason reason, long ms, double cost) {
		return new Result(new EvalSet.Question(id, category, "Pertanyaan " + id, ANY),
				new EvalSet.Answer("Jawaban", true, "knowledge", List.of()),
				reason == null ? List.of() : List.of("missing it"), reason, ms, cost);
	}
}
