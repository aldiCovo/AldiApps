package id.aldiab.prastika.assistant.knowledge;

import id.aldiab.prastika.assistant.knowledge.KnowledgeDocument.Source;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * Turns the FAQ markdown in {@code knowledge/faq/} into one document per question. The format is
 * described in that folder's README: every {@code ## } heading is a question, followed by an
 * {@code <!-- id: ... -->} line and the answer.
 */
public final class FaqParser {

	/** Marks a question the owner hasn't answered yet: it is never indexed, so the AI can't repeat a guess. */
	public static final String PLACEHOLDER = "PERLU DIISI PEMILIK";

	private static final Pattern ID = Pattern.compile("^<!--\\s*id:\\s*([a-z0-9-]+)\\s*-->$");
	private static final Pattern COMMENT = Pattern.compile("<!--.*?-->", Pattern.DOTALL);

	private FaqParser() {
	}

	/** The result of reading the folder: the questions to index, and the ones skipped as unanswered. */
	public record Result(List<KnowledgeDocument> documents, List<String> skipped) {
	}

	/** Reads every {@code *.md} file in the folder except README.md, sorted by name. */
	public static Result parseDirectory(Path dir) {
		List<Path> files;
		try (Stream<Path> listing = Files.list(dir)) {
			files = listing
					.filter(p -> p.getFileName().toString().endsWith(".md"))
					.filter(p -> !p.getFileName().toString().equalsIgnoreCase("README.md"))
					.sorted()
					.toList();
		} catch (IOException e) {
			throw new UncheckedIOException("can't list FAQ folder " + dir, e);
		}
		List<KnowledgeDocument> documents = new ArrayList<>();
		List<String> skipped = new ArrayList<>();
		Set<String> seen = new HashSet<>();
		for (Path file : files) {
			String markdown;
			try {
				markdown = Files.readString(file, StandardCharsets.UTF_8);
			} catch (IOException e) {
				throw new UncheckedIOException("can't read " + file, e);
			}
			Result one = parse(file.getFileName().toString(), markdown);
			for (KnowledgeDocument document : one.documents()) {
				if (!seen.add(document.sourceId())) {
					throw new IllegalArgumentException("FAQ id " + document.sourceId() + " is used twice (" + file + ")");
				}
				documents.add(document);
			}
			skipped.addAll(one.skipped());
		}
		return new Result(documents, skipped);
	}

	/** Parses one file. {@code name} only appears in error messages. */
	public static Result parse(String name, String markdown) {
		List<KnowledgeDocument> documents = new ArrayList<>();
		List<String> skipped = new ArrayList<>();
		String question = null;
		String id = null;
		StringBuilder answer = new StringBuilder();
		for (String line : markdown.split("\\R", -1)) {
			if (line.startsWith("## ")) {
				finish(name, question, id, answer, documents, skipped);
				question = line.substring(3).strip();
				id = null;
				answer.setLength(0);
				continue;
			}
			if (question == null) {
				continue;
			}
			Matcher m = ID.matcher(line.strip());
			if (id == null && m.matches()) {
				id = m.group(1);
				continue;
			}
			answer.append(line).append('\n');
		}
		finish(name, question, id, answer, documents, skipped);
		return new Result(documents, skipped);
	}

	private static void finish(String name, String question, String id, StringBuilder answer,
			List<KnowledgeDocument> documents, List<String> skipped) {
		if (question == null) {
			return;
		}
		if (id == null) {
			throw new IllegalArgumentException(name + ": question \"" + question + "\" has no <!-- id: ... --> line");
		}
		String body = COMMENT.matcher(answer).replaceAll("").strip();
		if (body.contains(PLACEHOLDER) || body.isEmpty()) {
			skipped.add(id);
			return;
		}
		documents.add(new KnowledgeDocument(Source.FAQ, id, question, question + "\n" + body));
	}
}
