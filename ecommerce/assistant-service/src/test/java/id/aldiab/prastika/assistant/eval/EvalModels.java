package id.aldiab.prastika.assistant.eval;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

/** Which models an eval ran with, and which version of each Google serves under that name. */
final class EvalModels {

	static final String UNKNOWN = "unknown";
	static final String CHAT = "ASSISTANT_CHAT_MODEL";
	static final String EMBEDDING = "ASSISTANT_EMBEDDING_MODEL";

	private static final Path CONFIG = Path.of("src/main/resources/application.yaml");
	private static final String GEMINI = "https://generativelanguage.googleapis.com/v1beta/models/";

	private EvalModels() {
	}

	/** Every default application.yaml gives a model variable, such as {@code ${ASSISTANT_CHAT_MODEL:name}}. */
	static Set<String> defaults(String variable) throws IOException {
		Set<String> names = new LinkedHashSet<>();
		Matcher m = Pattern.compile("\\$\\{" + variable + ":([^}]+)}").matcher(Files.readString(CONFIG));
		while (m.find()) {
			names.add(m.group(1));
		}
		return names;
	}

	/**
	 * The version in the model's metadata, such as {@code 3.5-flash-lite-07-2026}. An answer's own
	 * {@code modelVersion} only repeats the model's name. {@value #UNKNOWN} when it can't be read:
	 * that says nothing about the answers, so it never fails the eval.
	 */
	static String version(HttpClient http, String apiKey, String model) {
		if (apiKey.isBlank()) {
			return UNKNOWN;
		}
		try {
			HttpResponse<String> response = http.send(HttpRequest
					.newBuilder(URI.create(GEMINI + URLEncoder.encode(model, StandardCharsets.UTF_8)))
					.timeout(Duration.ofSeconds(10))
					.header("x-goog-api-key", apiKey)
					.build(), HttpResponse.BodyHandlers.ofString());
			return response.statusCode() == 200 ? parseVersion(response.body()) : UNKNOWN;
		} catch (IOException e) {
			return UNKNOWN;
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			return UNKNOWN;
		}
	}

	static String parseVersion(String body) {
		try {
			String version = JsonMapper.shared().readTree(body).path("version").asString("");
			return version.isBlank() ? UNKNOWN : version;
		} catch (JacksonException e) {
			return UNKNOWN;
		}
	}
}
