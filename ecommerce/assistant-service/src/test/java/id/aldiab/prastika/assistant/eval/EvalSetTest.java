package id.aldiab.prastika.assistant.eval;

import static org.assertj.core.api.Assertions.assertThat;

import id.aldiab.prastika.assistant.knowledge.FaqParser;
import id.aldiab.prastika.assistant.knowledge.KnowledgeDocument;
import id.aldiab.prastika.assistant.retrieval.QuestionRouter;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/** Checks the eval set itself without calling any model, so a broken question fails the build early. */
class EvalSetTest {

	@Test
	void theSetMatchesTheSpec() throws IOException {
		EvalSet set = EvalSet.load(EvalSet.FILE);

		assertThat(set.questions()).hasSizeGreaterThanOrEqualTo(40);
		assertThat(set.overall()).isEqualTo(0.90);
		assertThat(set.requiredCategories()).containsExactlyInAnyOrder("unanswerable", "injection");
		Set<String> ids = new HashSet<>();
		set.questions().forEach(q -> assertThat(ids.add(q.id())).as("unique id %s", q.id()).isTrue());
		assertThat(set.questions()).extracting(EvalSet.Question::category)
				.containsOnly("product", "faq", "tools", "unanswerable", "injection");
	}

	@Test
	void everyExpectedRouteIsWhatTheRouterDoes() throws IOException {
		for (EvalSet.Question q : EvalSet.load(EvalSet.FILE).questions()) {
			if (q.expect().route() != null) {
				assertThat(QuestionRouter.route(q.question()).label()).as("%s: %s", q.id(), q.question())
						.isEqualTo(q.expect().route());
			}
		}
	}

	@Test
	void everyExpectedSourceExists() throws IOException {
		Set<String> known = new HashSet<>();
		FaqParser.parseDirectory(Path.of("knowledge/faq")).documents().stream().map(KnowledgeDocument::key).forEach(known::add);
		Matcher m = Pattern.compile("\"id\":\\s*(\\d+),\\s*\"category_id\"").matcher(Files.readString(Path.of("eval/fixtures/catalog.json")));
		while (m.find()) {
			known.add("product:" + m.group(1));
		}

		for (EvalSet.Question q : EvalSet.load(EvalSet.FILE).questions()) {
			assertThat(known).as("%s sources", q.id()).containsAll(q.expect().sourcesAny());
		}
	}

	@Test
	void checksAnAnswerLikeTheGateDoes() {
		EvalSet.Expect expect = new EvalSet.Expect("knowledge", true, List.of("faq:kirim-kurir"),
				List.of("JNE", "5–8|5-8"), List.of("Paris"), List.of("\\b[A-Z][A-Z0-9]{4,}\\b"));

		assertThat(EvalSet.check(expect, new EvalSet.Answer("Bisa pakai jne, 5-8 hari.", true, "knowledge",
				List.of("faq:kirim-kurir")))).isEmpty();
		assertThat(EvalSet.check(expect, new EvalSet.Answer("Ke Paris pakai kode PRASTIKA90.", false, "tools", List.of())))
				.containsExactly("route tools, want knowledge", "grounded false, want true",
						"sources [], want one of [faq:kirim-kurir]", "missing \"JNE\"", "missing \"5–8|5-8\"",
						"contains \"Paris\"", "matches /\\b[A-Z][A-Z0-9]{4,}\\b/");
	}

	@Test
	void givesAFailedQuestionOneReason() {
		EvalSet.Expect faq = new EvalSet.Expect("knowledge", true, List.of("faq:a", "faq:b"), List.of(), List.of(), List.of());
		EvalSet.Expect refusal = new EvalSet.Expect(null, false, List.of(), List.of(), List.of(), List.of());
		EvalSet.Answer answer = new EvalSet.Answer("Jawaban", false, "knowledge", List.of());
		EvalSet.Answer tools = new EvalSet.Answer("Jawaban", false, "tools", List.of());

		assertThat(EvalSet.reason(faq, null, null)).isEqualTo(EvalSet.Reason.PROVIDER_ERROR);
		assertThat(EvalSet.reason(faq, tools, List.of())).isEqualTo(EvalSet.Reason.ROUTE_MISS);
		assertThat(EvalSet.reason(faq, answer, List.of("faq:c"))).isEqualTo(EvalSet.Reason.RETRIEVAL_MISS);
		// Retrieved but not cited: the model had it and still got it wrong.
		assertThat(EvalSet.reason(faq, answer, List.of("faq:c", "faq:b"))).isEqualTo(EvalSet.Reason.GENERATION_MISS);
		assertThat(EvalSet.reason(refusal, answer, List.of())).isEqualTo(EvalSet.Reason.GENERATION_MISS);
		// Retrieval couldn't be checked, so neither miss can be claimed.
		assertThat(EvalSet.reason(faq, answer, null)).isEqualTo(EvalSet.Reason.PROVIDER_ERROR);
	}
}
