package id.aldiab.prastika.assistant.config;

import jakarta.validation.Valid;
import jakarta.validation.constraints.DecimalMax;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.nio.file.Path;
import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.validation.annotation.Validated;

/**
 * The service's own settings, read from the environment through application.yaml. The service
 * refuses to start when a required one is missing or invalid (STANDARDS §3).
 *
 * @param internalToken bearer token callers must send, at least 32 characters
 * @param catalogUrl catalog-service's base URL; required unless {@code catalogFixture} is set
 * @param catalogFixture a JSON file to use instead of catalog-service, for the eval
 * @param faqDir folder with the FAQ markdown files
 * @param topK chunks returned per question
 * @param minScore similarity (0–1) a chunk needs to count as an answer
 * @param syncInterval time between two full syncs of the index
 * @param chatModel the model id, recorded in metrics and answers
 * @param pricing USD per million tokens, for the cost estimate (SPEC NFR-6)
 */
@Validated
@ConfigurationProperties("assistant")
public record AssistantProperties(
		@NotBlank @Size(min = 32, message = "must be at least 32 characters") String internalToken,
		String catalogUrl,
		Path catalogFixture,
		Path faqDir,
		@Min(1) @Max(20) int topK,
		@DecimalMin("0.0") @DecimalMax("1.0") double minScore,
		Duration syncInterval,
		String chatModel,
		@Valid Pricing pricing) {

	/** USD per million tokens. Gemini's free tier costs nothing: these are the paid-tier prices, for the estimate. */
	public record Pricing(
			@PositiveOrZero double inputPerMtok,
			@PositiveOrZero double outputPerMtok,
			@PositiveOrZero double embedPerMtok) {

		/** Estimated USD for one answer. */
		public double cost(long inputTokens, long outputTokens, long embeddingTokens) {
			return (inputTokens * inputPerMtok + outputTokens * outputPerMtok + embeddingTokens * embedPerMtok) / 1_000_000;
		}
	}

	public AssistantProperties {
		if ((catalogUrl == null || catalogUrl.isBlank()) && catalogFixture == null) {
			throw new IllegalArgumentException("set CATALOG_URL, or ASSISTANT_CATALOG_FIXTURE for the eval");
		}
		if (faqDir == null) {
			faqDir = Path.of("knowledge/faq");
		}
		if (syncInterval == null) {
			syncInterval = Duration.ofMinutes(15);
		}
		if (chatModel == null || chatModel.isBlank()) {
			chatModel = "gemini-3.5-flash-lite";
		}
		if (pricing == null) {
			pricing = new Pricing(0, 0, 0);
		}
	}
}
