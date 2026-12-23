package id.aldiab.prastika.assistant.config;

import jakarta.validation.constraints.DecimalMax;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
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
 * @param catalogUrl catalog-service's base URL
 * @param faqDir folder with the FAQ markdown files
 * @param topK chunks returned per question
 * @param minScore similarity (0–1) a chunk needs to count as an answer
 * @param syncInterval time between two full syncs of the index
 */
@Validated
@ConfigurationProperties("assistant")
public record AssistantProperties(
		@NotBlank @Size(min = 32, message = "must be at least 32 characters") String internalToken,
		@NotBlank String catalogUrl,
		Path faqDir,
		@Min(1) @Max(20) int topK,
		@DecimalMin("0.0") @DecimalMax("1.0") double minScore,
		Duration syncInterval) {

	public AssistantProperties {
		if (faqDir == null) {
			faqDir = Path.of("knowledge/faq");
		}
		if (syncInterval == null) {
			syncInterval = Duration.ofMinutes(15);
		}
	}
}
