package id.aldiab.prastika.assistant.eval;

import java.io.IOException;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import org.yaml.snakeyaml.LoaderOptions;
import org.yaml.snakeyaml.Yaml;
import org.yaml.snakeyaml.constructor.SafeConstructor;

/** eval/questions.yaml, and how one answer is checked against a question's expectations. */
public record EvalSet(double overall, List<String> requiredCategories, List<Question> questions) {

	public static final Path FILE = Path.of("eval/questions.yaml");

	public record Expect(String route, Boolean grounded, List<String> sourcesAny, List<String> include,
			List<String> exclude, List<String> excludeRegex) {
	}

	public record Question(String id, String category, String question, Expect expect) {
	}

	/** What {@code POST /v1/ask} answered, as far as the checks need it. */
	public record Answer(String answer, boolean grounded, String route, List<String> sources) {
	}

	/** Why a question failed (CR-001), in the order {@link #reason} tries them. */
	public enum Reason {
		/** The service gave no answer, usually because Gemini refused or timed out. */
		PROVIDER_ERROR,
		/** The question went to the bot's tools instead of the index, or the other way round. */
		ROUTE_MISS,
		/** None of the expected sources was among the retrieved chunks. */
		RETRIEVAL_MISS,
		/** The right chunks were there but the answer is wrong, or it should have been a refusal. */
		GENERATION_MISS;

		public String label() {
			return name().toLowerCase(Locale.ROOT);
		}
	}

	@SuppressWarnings("unchecked")
	public static EvalSet load(Path file) throws IOException {
		Map<String, Object> root;
		try (Reader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
			root = new Yaml(new SafeConstructor(new LoaderOptions())).load(reader);
		}
		Map<String, Object> gate = (Map<String, Object>) root.get("gate");
		List<Question> questions = new ArrayList<>();
		for (Map<String, Object> q : (List<Map<String, Object>>) root.get("questions")) {
			Map<String, Object> e = (Map<String, Object>) q.getOrDefault("expect", Map.of());
			questions.add(new Question((String) q.get("id"), (String) q.get("category"), (String) q.get("question"),
					new Expect((String) e.get("route"), (Boolean) e.get("grounded"), strings(e.get("sources_any")),
							strings(e.get("include")), strings(e.get("exclude")), strings(e.get("exclude_regex")))));
		}
		return new EvalSet(((Number) gate.get("overall")).doubleValue(),
				strings(gate.get("required_categories")), questions);
	}

	/** Every failed check, empty when the answer passes. */
	public static List<String> check(Expect expect, Answer answer) {
		List<String> failures = new ArrayList<>();
		String text = answer.answer() == null ? "" : answer.answer();
		String lower = text.toLowerCase(Locale.ROOT);
		if (expect.route() != null && !expect.route().equals(answer.route())) {
			failures.add("route " + answer.route() + ", want " + expect.route());
		}
		if (expect.grounded() != null && expect.grounded() != answer.grounded()) {
			failures.add("grounded " + answer.grounded() + ", want " + expect.grounded());
		}
		if (!expect.sourcesAny().isEmpty() && expect.sourcesAny().stream().noneMatch(answer.sources()::contains)) {
			failures.add("sources " + answer.sources() + ", want one of " + expect.sourcesAny());
		}
		for (String item : expect.include()) {
			boolean found = false;
			for (String alternative : item.split("\\|")) {
				found |= lower.contains(alternative.toLowerCase(Locale.ROOT));
			}
			if (!found) {
				failures.add("missing \"" + item + "\"");
			}
		}
		for (String item : expect.exclude()) {
			if (lower.contains(item.toLowerCase(Locale.ROOT))) {
				failures.add("contains \"" + item + "\"");
			}
		}
		for (String regex : expect.excludeRegex()) {
			if (Pattern.compile(regex).matcher(text).find()) {
				failures.add("matches /" + regex + "/");
			}
		}
		return failures;
	}

	/**
	 * The one reason a failed question gets.
	 *
	 * @param answer what the service answered, or null when it gave no answer
	 * @param retrieved every chunk {@code POST /v1/retrieve} finds for the question, as
	 *        {@code source:id}. The answer's own sources won't do: they are only the cited ones.
	 *        Null when that couldn't be read. Only looked at when the question expects sources.
	 */
	public static Reason reason(Expect expect, Answer answer, List<String> retrieved) {
		if (answer == null) {
			return Reason.PROVIDER_ERROR;
		}
		if (expect.route() != null && !expect.route().equals(answer.route())) {
			return Reason.ROUTE_MISS;
		}
		if (expect.sourcesAny().isEmpty()) {
			return Reason.GENERATION_MISS;
		}
		if (retrieved == null) {
			return Reason.PROVIDER_ERROR;
		}
		return expect.sourcesAny().stream().anyMatch(retrieved::contains) ? Reason.GENERATION_MISS : Reason.RETRIEVAL_MISS;
	}

	private static List<String> strings(Object value) {
		if (value == null) {
			return List.of();
		}
		return ((List<?>) value).stream().map(String::valueOf).toList();
	}
}
