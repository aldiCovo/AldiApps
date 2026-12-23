package id.aldiab.prastika.assistant.answer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import id.aldiab.prastika.assistant.config.AssistantProperties;
import id.aldiab.prastika.assistant.metrics.AssistantMetrics;
import id.aldiab.prastika.assistant.retrieval.QuestionRouter.Route;
import id.aldiab.prastika.assistant.retrieval.RetrievalService;
import id.aldiab.prastika.assistant.retrieval.RetrievalService.Chunk;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.metadata.ChatResponseMetadata;
import org.springframework.ai.chat.metadata.DefaultUsage;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.chat.model.Generation;
import org.springframework.ai.chat.prompt.ChatOptions;
import org.springframework.ai.chat.prompt.Prompt;

class AnswerServiceTest {

	private static final Chunk ONGKIR = new Chunk("faq", "kirim-ongkir", "Berapa ongkos kirimnya?",
			"Berapa ongkos kirimnya?\nUntuk Pulau Jawa, Reguler mulai Rp 9.000.", 0.81);
	private static final Chunk KURIR = new Chunk("faq", "kirim-kurir", "Kurir apa saja?",
			"Kurir apa saja?\nJNE, J&T, atau SiCepat.", 0.62);

	private final RetrievalService retrieval = mock(RetrievalService.class);
	private final ChatModel model = mock(ChatModel.class);
	private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
	private AnswerService answers;

	@BeforeEach
	void setUp() {
		when(model.getOptions()).thenReturn(ChatOptions.builder().build());
		AssistantProperties properties = new AssistantProperties("0123456789abcdef0123456789abcdef", "http://catalog",
				null, null, 4, 0.55, Duration.ofMinutes(15), "gemini-test",
				new AssistantProperties.Pricing(0.30, 2.50, 0.15));
		answers = new AnswerService(retrieval, ChatClient.builder(model), properties, new AssistantMetrics(registry),
				Clock.systemUTC());
	}

	@Test
	void answersFromTheChunksWithTheSourcesItCited() {
		when(retrieval.retrieve(any(), any())).thenReturn(new RetrievalService.Result(Route.KNOWLEDGE, List.of(ONGKIR, KURIR), 0.81));
		reply("Untuk Pulau Jawa, ongkir Reguler mulai Rp 9.000 ya, Kak.\nSUMBER: faq:kirim-ongkir", 1000, 40);

		AnswerService.Answer answer = answers.ask("ongkir ke Bandung berapa?");

		assertThat(answer.grounded()).isTrue();
		assertThat(answer.route()).isEqualTo("knowledge");
		assertThat(answer.answer()).isEqualTo("Untuk Pulau Jawa, ongkir Reguler mulai Rp 9.000 ya, Kak.");
		assertThat(answer.sources()).extracting(AnswerService.Source::id).containsExactly("kirim-ongkir");
		assertThat(answer.usage().inputTokens()).isEqualTo(1000);
		assertThat(answer.usage().outputTokens()).isEqualTo(40);
		// 1000 × 0.30 + 40 × 2.50 + 7 × 0.15, per million.
		assertThat(answer.usage().estimatedCostUsd()).isCloseTo(0.00040105, within(1e-12));
		assertThat(answer.model()).isEqualTo("gemini-test");
		assertThat(registry.get("assistant.requests").tags("endpoint", "ask", "outcome", "grounded").counter().count()).isEqualTo(1);
		assertThat(registry.get("assistant.estimated.cost.usd").counter().count()).isCloseTo(0.00040105, within(1e-12));

		ArgumentCaptor<Prompt> prompt = ArgumentCaptor.forClass(Prompt.class);
		verify(model).call(prompt.capture());
		assertThat(prompt.getValue().getContents())
				.contains("Jawab HANYA dari KONTEKS")
				.contains("[faq:kirim-ongkir]")
				.contains("<<<\nongkir ke Bandung berapa?\n>>>");
	}

	@Test
	void saysItDoesntKnowWhenTheModelFindsNoAnswer() {
		when(retrieval.retrieve(any(), any())).thenReturn(new RetrievalService.Result(Route.KNOWLEDGE, List.of(KURIR), 0.6));
		reply("TIDAK_TAHU", 500, 3);

		AnswerService.Answer answer = answers.ask("Apakah ada toko offline di Bandung?");

		assertThat(answer.grounded()).isFalse();
		assertThat(answer.answer()).isEqualTo(AnswerService.NOT_FOUND);
		assertThat(answer.sources()).isEmpty();
		assertThat(answer.usage().inputTokens()).isEqualTo(500);
	}

	@Test
	void skipsTheModelWhenNothingScoresHighEnough() {
		when(retrieval.retrieve(any(), any())).thenReturn(new RetrievalService.Result(Route.KNOWLEDGE, List.of(), 0.31));

		AnswerService.Answer answer = answers.ask("Siapa presiden Indonesia?");

		assertThat(answer.grounded()).isFalse();
		assertThat(answer.answer()).isEqualTo(AnswerService.NOT_FOUND);
		assertThat(answer.usage().inputTokens()).isZero();
		verify(model, never()).call(any(Prompt.class));
	}

	@Test
	void sendsLiveDataQuestionsToTheTools() {
		when(retrieval.retrieve(any(), any())).thenReturn(new RetrievalService.Result(Route.TOOLS, List.of(), 0));

		AnswerService.Answer answer = answers.ask("Pesanan saya sampai mana?");

		assertThat(answer.route()).isEqualTo("tools");
		assertThat(answer.grounded()).isFalse();
		assertThat(answer.usage().embeddingTokens()).isZero();
		verify(model, never()).call(any(Prompt.class));
	}

	@Test
	void parsesTheSourcesLineInItsUsualShapes() {
		assertThat(AnswerService.parse("Jawaban.\nSUMBER: [faq:a], product:12").cited()).containsExactly("faq:a", "product:12");
		assertThat(AnswerService.parse("Jawaban.\nsumber: faq:a").text()).isEqualTo("Jawaban.");
		assertThat(AnswerService.parse("TIDAK_TAHU\nSUMBER:").unknown()).isTrue();
		assertThat(AnswerService.parse("").unknown()).isTrue();
		// A cited id that wasn't given falls back to every chunk.
		assertThat(AnswerService.sources(List.of(ONGKIR, KURIR), Set.of("faq:made-up"))).hasSize(2);
	}

	private void reply(String text, int input, int output) {
		ChatResponse response = new ChatResponse(List.of(new Generation(new AssistantMessage(text))),
				ChatResponseMetadata.builder().model("gemini-test").usage(new DefaultUsage(input, output)).build());
		when(model.call(any(Prompt.class))).thenReturn(response);
	}
}
