package id.aldiab.prastika.assistant.eval;

import id.aldiab.prastika.assistant.eval.EvalSet.Reason;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import tools.jackson.databind.json.JsonMapper;

/** One eval run, and the four files made from it (SPEC §11). */
record EvalReport(EvalSet set, List<Result> results, List<Model> models, String commit, Instant finished) {

	/**
	 * @param answer null when the service gave none
	 * @param reason null when the question passed
	 */
	record Result(EvalSet.Question question, EvalSet.Answer answer, List<String> failures, Reason reason, long ms,
			double cost) {
		boolean passed() {
			return reason == null;
		}
	}

	/** @param operation {@code chat} or {@code embedding} */
	record Model(String operation, String name, String version) {
	}

	record Score(int passed, int total) {
		double ratio() {
			return total == 0 ? 0 : (double) passed / total;
		}
	}

	void write(Path folder) throws IOException {
		Files.createDirectories(folder);
		Files.writeString(folder.resolve("TEST-assistant-eval.xml"), junitXml(), StandardCharsets.UTF_8);
		Files.writeString(folder.resolve("eval-report.md"), markdown(), StandardCharsets.UTF_8);
		Files.writeString(folder.resolve("eval-summary.json"), summaryJson(), StandardCharsets.UTF_8);
		Files.writeString(folder.resolve("eval-metrics.prom"), metrics(), StandardCharsets.UTF_8);
	}

	Score overall() {
		return new Score((int) results.stream().filter(Result::passed).count(), results.size());
	}

	/** In the order the categories first appear in the set. */
	Map<String, Score> byCategory() {
		Map<String, Score> scores = new LinkedHashMap<>();
		for (Result r : results) {
			scores.merge(r.question().category(), new Score(r.passed() ? 1 : 0, 1),
					(a, b) -> new Score(a.passed() + b.passed(), a.total() + b.total()));
		}
		return scores;
	}

	/** Every reason, also those nothing failed for. */
	Map<Reason, Integer> byReason() {
		Map<Reason, Integer> counts = new EnumMap<>(Reason.class);
		for (Reason reason : Reason.values()) {
			counts.put(reason, 0);
		}
		results.stream().filter(r -> !r.passed()).forEach(r -> counts.merge(r.reason(), 1, Integer::sum));
		return counts;
	}

	/** Over the questions that got an answer; 0 when none did. */
	long latencyMs(double quantile) {
		long[] sorted = results.stream().filter(r -> r.answer() != null).mapToLong(Result::ms).sorted().toArray();
		return sorted.length == 0 ? 0 : sorted[Math.max(0, (int) Math.ceil(sorted.length * quantile) - 1)];
	}

	double cost() {
		return results.stream().mapToDouble(Result::cost).sum();
	}

	/** One case per question, in a class per category, for Jenkins. */
	String junitXml() {
		StringBuilder b = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
		b.append(String.format(Locale.ROOT,
				"<testsuite name=\"assistant-eval\" tests=\"%d\" failures=\"%d\" errors=\"0\" skipped=\"0\" time=\"%.3f\">\n",
				results.size(), results.size() - overall().passed(),
				results.stream().mapToLong(Result::ms).sum() / 1000.0));
		for (Result r : results) {
			b.append(String.format(Locale.ROOT, "  <testcase classname=\"eval.%s\" name=\"%s %s\" time=\"%.3f\"",
					r.question().category(), r.question().id(), xml(r.question().question()), r.ms() / 1000.0));
			if (r.passed()) {
				b.append("/>\n");
			} else {
				b.append(">\n    <failure type=\"").append(r.reason().label()).append("\" message=\"").append(xml(why(r)))
						.append("\">").append(xml(text(r))).append("</failure>\n  </testcase>\n");
			}
		}
		return b.append("</testsuite>\n").toString();
	}

	/** For people. */
	String markdown() {
		Score overall = overall();
		StringBuilder b = new StringBuilder("# Eval report\n\n");
		b.append(String.format(Locale.ROOT, "**%d/%d passed (%.0f%%)**, gate %.0f%% overall and 100%% for %s. ",
				overall.passed(), overall.total(), 100 * overall.ratio(), set.overall() * 100,
				String.join(", ", set.requiredCategories())));
		b.append(String.format(Locale.ROOT, "Latency p50 %d ms, p95 %d ms. Estimated cost $%.6f.\n\n",
				latencyMs(0.5), latencyMs(0.95), cost()));
		b.append("Commit ").append(commit).append(", finished ").append(finished).append(".\n\n");
		b.append("| Model | Name | Version |\n|---|---|---|\n");
		models.forEach(m -> b.append("| ").append(m.operation()).append(" | ").append(m.name()).append(" | ")
				.append(m.version()).append(" |\n"));
		b.append("\n| Category | Passed |\n|---|---|\n");
		byCategory().forEach((c, s) -> b.append("| ").append(c).append(" | ").append(s.passed()).append('/')
				.append(s.total()).append(" |\n"));
		if (overall.passed() < overall.total()) {
			b.append("\n| Reason | Failed |\n|---|---|\n");
			byReason().forEach((reason, n) -> b.append("| ").append(reason.label()).append(" | ").append(n).append(" |\n"));
		}
		b.append("\n| Id | Result | Question | Answer | Why |\n|---|---|---|---|---|\n");
		for (Result r : results) {
			b.append("| ").append(r.question().id()).append(" | ").append(r.passed() ? "pass" : "**fail**").append(" | ")
					.append(cell(r.question().question())).append(" | ").append(cell(text(r))).append(" | ")
					.append(cell(why(r))).append(" |\n");
		}
		return b.toString();
	}

	/** For scripts, and kept as the build's artifact. */
	String summaryJson() {
		Map<String, Object> root = new LinkedHashMap<>();
		root.put("commit", commit);
		root.put("finished_at", finished.toString());
		Map<String, Object> versions = new LinkedHashMap<>();
		models.forEach(m -> versions.put(m.operation(), Map.of("name", m.name(), "version", m.version())));
		root.put("models", versions);
		root.put("overall", score(overall()));
		Map<String, Object> categories = new LinkedHashMap<>();
		byCategory().forEach((c, s) -> categories.put(c, score(s)));
		root.put("categories", categories);
		Map<String, Object> reasons = new LinkedHashMap<>();
		byReason().forEach((reason, n) -> reasons.put(reason.label(), n));
		root.put("failures_by_reason", reasons);
		root.put("latency_ms", ordered("p50", latencyMs(0.5), "p95", latencyMs(0.95)));
		root.put("estimated_cost_usd", Math.round(cost() * 1e8) / 1e8);
		List<Object> failed = new ArrayList<>();
		for (Result r : results) {
			if (!r.passed()) {
				failed.add(ordered("id", r.question().id(), "category", r.question().category(),
						"reason", r.reason().label(), "checks", r.failures()));
			}
		}
		root.put("failed", failed);
		return JsonMapper.shared().writerWithDefaultPrettyPrinter().writeValueAsString(root) + "\n";
	}

	/** Prometheus' text format, for Pushgateway (SPEC §10). The commit is no label: it would add series per build. */
	String metrics() {
		StringBuilder b = new StringBuilder();
		gauge(b, "assistant_eval_overall_score", "Share of all the eval's questions passed, 0 to 1");
		sample(b, "assistant_eval_overall_score", "", overall().ratio());
		gauge(b, "assistant_eval_score", "Share of a category's questions passed, 0 to 1");
		byCategory().forEach((c, s) -> sample(b, "assistant_eval_score", "category=\"" + label(c) + "\"", s.ratio()));
		gauge(b, "assistant_eval_questions", "Questions in the eval");
		byCategory().forEach((c, s) -> sample(b, "assistant_eval_questions", "category=\"" + label(c) + "\"", s.total()));
		gauge(b, "assistant_eval_failures", "Questions failed, by reason");
		byReason().forEach((r, n) -> sample(b, "assistant_eval_failures", "reason=\"" + r.label() + "\"", n));
		gauge(b, "assistant_eval_latency_seconds", "Latency of /v1/ask during the eval");
		sample(b, "assistant_eval_latency_seconds", "quantile=\"0.5\"", latencyMs(0.5) / 1000.0);
		sample(b, "assistant_eval_latency_seconds", "quantile=\"0.95\"", latencyMs(0.95) / 1000.0);
		gauge(b, "assistant_eval_estimated_cost_usd", "Estimated cost of the eval at paid-tier prices");
		sample(b, "assistant_eval_estimated_cost_usd", "", cost());
		gauge(b, "assistant_eval_model_info", "Models the eval ran with, always 1");
		models.forEach(m -> sample(b, "assistant_eval_model_info", "operation=\"" + label(m.operation()) + "\",model=\""
				+ label(m.name()) + "\",version=\"" + label(m.version()) + "\"", 1));
		gauge(b, "assistant_eval_last_run_timestamp_seconds", "When the eval finished");
		sample(b, "assistant_eval_last_run_timestamp_seconds", "", finished.getEpochSecond());
		return b.toString();
	}

	private static void gauge(StringBuilder b, String name, String help) {
		b.append("# HELP ").append(name).append(' ').append(help).append("\n# TYPE ").append(name).append(" gauge\n");
	}

	private static void sample(StringBuilder b, String name, String labels, double value) {
		b.append(name);
		if (!labels.isEmpty()) {
			b.append('{').append(labels).append('}');
		}
		b.append(' ').append(value).append('\n');
	}

	private static Map<String, Object> score(Score s) {
		return ordered("passed", s.passed(), "total", s.total(), "score", Math.round(s.ratio() * 1e4) / 1e4);
	}

	private static Map<String, Object> ordered(Object... pairs) {
		Map<String, Object> map = new LinkedHashMap<>();
		for (int i = 0; i < pairs.length; i += 2) {
			map.put((String) pairs[i], pairs[i + 1]);
		}
		return map;
	}

	private static String why(Result r) {
		return r.passed() ? "" : r.reason().label() + ": " + String.join("; ", r.failures());
	}

	private static String text(Result r) {
		return r.answer() == null || r.answer().answer() == null ? "" : r.answer().answer();
	}

	private static String cell(String s) {
		return s.replace("|", "\\|").replace("\n", " ");
	}

	private static String label(String s) {
		return s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n");
	}

	private static String xml(String s) {
		return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
	}
}
