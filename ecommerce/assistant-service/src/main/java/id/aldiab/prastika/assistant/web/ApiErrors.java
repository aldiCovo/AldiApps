package id.aldiab.prastika.assistant.web;

import id.aldiab.prastika.assistant.metrics.AssistantMetrics;
import java.util.Map;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/** Errors as {@code {"error": "..."}}, like the Go services. A provider quota or timeout is a 503 (SPEC FR-11). */
@RestControllerAdvice
public class ApiErrors {

	private static final Logger log = LoggerFactory.getLogger(ApiErrors.class);

	private final AssistantMetrics metrics;

	public ApiErrors(AssistantMetrics metrics) {
		this.metrics = metrics;
	}

	@ExceptionHandler(MethodArgumentNotValidException.class)
	public ResponseEntity<Map<String, String>> invalid(MethodArgumentNotValidException e) {
		String message = e.getBindingResult().getFieldErrors().stream()
				.map(f -> f.getField() + " " + f.getDefaultMessage())
				.collect(Collectors.joining(", "));
		return ResponseEntity.badRequest().body(Map.of("error", message));
	}

	@ExceptionHandler(HttpMessageNotReadableException.class)
	public ResponseEntity<Map<String, String>> unreadable(HttpMessageNotReadableException e) {
		return ResponseEntity.badRequest().body(Map.of("error", "the body must be JSON"));
	}

	@ExceptionHandler(RuntimeException.class)
	public ResponseEntity<Map<String, String>> failed(RuntimeException e) {
		String reason = ProviderErrors.classify(e);
		if (ProviderErrors.fromProvider(e)) {
			metrics.llmError(reason);
		}
		if (!reason.equals(ProviderErrors.OTHER)) {
			log.warn("the AI provider refused: {} ({})", reason, e.toString());
			return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of("error", reason));
		}
		log.error("request failed", e);
		return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(Map.of("error", "internal error"));
	}
}
