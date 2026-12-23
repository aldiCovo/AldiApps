package id.aldiab.prastika.assistant.web;

import java.net.http.HttpTimeoutException;
import java.util.Locale;
import java.util.concurrent.TimeoutException;

/** Tells a provider's quota or timeout from other failures, by walking the exception's causes. */
public final class ProviderErrors {

	public static final String QUOTA = "quota";
	public static final String TIMEOUT = "timeout";
	public static final String OTHER = "other";

	private ProviderErrors() {
	}

	/** Whether the failure came from the AI provider's client (Gemini's SDK or Spring AI). */
	public static boolean fromProvider(Throwable error) {
		for (Throwable t = error; t != null; t = t.getCause() == t ? null : t.getCause()) {
			String name = t.getClass().getName();
			if (name.startsWith("com.google.genai.") || name.startsWith("org.springframework.ai.")) {
				return true;
			}
		}
		return false;
	}

	public static String classify(Throwable error) {
		for (Throwable t = error; t != null; t = t.getCause() == t ? null : t.getCause()) {
			if (t instanceof TimeoutException || t instanceof HttpTimeoutException
					|| t instanceof java.net.SocketTimeoutException) {
				return TIMEOUT;
			}
			String message = t.getMessage() == null ? "" : t.getMessage().toLowerCase(Locale.ROOT);
			if (message.contains("resource_exhausted") || message.contains("quota") || message.contains("429")
					|| message.contains("rate limit")) {
				return QUOTA;
			}
			if (message.contains("deadline_exceeded") || message.contains("timed out")) {
				return TIMEOUT;
			}
		}
		return OTHER;
	}
}
