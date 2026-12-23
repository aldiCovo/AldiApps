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

	private static List<String> strings(Object value) {
		if (value == null) {
			return List.of();
		}
		return ((List<?>) value).stream().map(String::valueOf).toList();
	}
}
