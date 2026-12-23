package id.aldiab.prastika.assistant.knowledge;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import id.aldiab.prastika.assistant.knowledge.KnowledgeDocument.Source;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

class FaqParserTest {

	@Test
	void parsesOneDocumentPerQuestion() {
		String markdown = """
				# Pengiriman

				<!-- A comment for editors, ignored. -->

				## Kurir apa saja?
				<!-- id: kirim-kurir -->
				JNE, J&T, atau SiCepat.

				## Berapa ongkirnya?
				<!-- id: kirim-ongkir -->
				Mulai Rp 9.000.
				<!-- editor note -->
				Tergantung provinsi.
				""";

		FaqParser.Result result = FaqParser.parse("pengiriman.md", markdown);

		assertThat(result.skipped()).isEmpty();
		assertThat(result.documents()).extracting(KnowledgeDocument::sourceId).containsExactly("kirim-kurir", "kirim-ongkir");
		KnowledgeDocument ongkir = result.documents().get(1);
		assertThat(ongkir.source()).isEqualTo(Source.FAQ);
		assertThat(ongkir.title()).isEqualTo("Berapa ongkirnya?");
		assertThat(ongkir.text()).isEqualTo("Berapa ongkirnya?\nMulai Rp 9.000.\n\nTergantung provinsi.");
		assertThat(ongkir.key()).isEqualTo("faq:kirim-ongkir");
	}

	@Test
	void skipsQuestionsTheOwnerHasntAnswered() {
		String markdown = """
				## Berapa lama batas retur?
				<!-- id: retur-batas -->
				> **PERLU DIISI PEMILIK**: misalnya 3 hari.

				## Bisa tukar ukuran?
				<!-- id: retur-tukar -->
				Bisa, lewat admin.
				""";

		FaqParser.Result result = FaqParser.parse("retur.md", markdown);

		assertThat(result.skipped()).containsExactly("retur-batas");
		assertThat(result.documents()).extracting(KnowledgeDocument::sourceId).containsExactly("retur-tukar");
	}

	@Test
	void refusesAQuestionWithoutAnId() {
		assertThatThrownBy(() -> FaqParser.parse("x.md", "## Tanpa id?\nJawaban.\n"))
				.isInstanceOf(IllegalArgumentException.class)
				.hasMessageContaining("Tanpa id?");
	}

	@Test
	void theShopsFaqParsesWithUniqueIds() {
		FaqParser.Result result = FaqParser.parseDirectory(Path.of("knowledge/faq"));

		assertThat(result.documents()).hasSizeGreaterThanOrEqualTo(30);
		Set<String> ids = new HashSet<>();
		for (KnowledgeDocument d : result.documents()) {
			assertThat(ids.add(d.sourceId())).as("unique id %s", d.sourceId()).isTrue();
			assertThat(d.text()).doesNotContain(FaqParser.PLACEHOLDER).doesNotContain("<!--");
		}
		// The returns policy isn't written yet, so the AI must not answer it from a guess.
		assertThat(result.skipped()).contains("retur-batas-waktu", "produk-panduan-ukuran");
	}

	@Test
	void theHashChangesOnlyWithTheContent() {
		KnowledgeDocument a = new KnowledgeDocument(Source.FAQ, "x", "Judul", "Isi");
		KnowledgeDocument same = new KnowledgeDocument(Source.FAQ, "x", "Judul", "Isi");
		KnowledgeDocument changed = new KnowledgeDocument(Source.FAQ, "x", "Judul", "Isi baru");

		assertThat(a.hash()).isEqualTo(same.hash()).isNotEqualTo(changed.hash());
		assertThat(a.documentId()).isEqualTo(changed.documentId());
		assertThat(List.of(a.documentId(), new KnowledgeDocument(Source.PRODUCT, "x", "J", "I").documentId()))
				.doesNotHaveDuplicates();
	}
}
