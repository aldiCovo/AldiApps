package id.aldiab.prastika.assistant.knowledge;

import static org.assertj.core.api.Assertions.assertThat;

import id.aldiab.prastika.assistant.catalog.Product;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class ProductDocumentsTest {

	private static final Map<Long, String> CATEGORIES = Map.of(1L, "Gamis");

	@Test
	void writesTheProductInIndonesianWithoutStock() {
		Product product = new Product(12, 1L, " Gamis Alya ", "Bahan wolfis, adem dan tidak menerawang.", 289000, 289000,
				null, List.of(
						new Product.Variant("M", "Hitam"),
						new Product.Variant("L", "Hitam"),
						new Product.Variant("M", "Navy")));

		KnowledgeDocument d = ProductDocuments.of(product, CATEGORIES);

		assertThat(d.key()).isEqualTo("product:12");
		assertThat(d.title()).isEqualTo("Gamis Alya");
		assertThat(d.text()).isEqualTo("""
				Produk: Gamis Alya
				Kategori: Gamis
				Harga: Rp 289.000
				Ukuran: M, L
				Warna: Hitam, Navy
				Deskripsi: Bahan wolfis, adem dan tidak menerawang.""");
	}

	@Test
	void showsASaleWithItsEndDateInJakartaTime() {
		Product.Sale sale = new Product.Sale(199000, OffsetDateTime.parse("2026-12-20T00:00:00Z"),
				OffsetDateTime.parse("2026-12-31T20:00:00Z"), true);
		Product product = new Product(3, null, "Blouse Rara", "", 199000, 250000, sale, List.of());

		String text = ProductDocuments.of(product, CATEGORIES).text();

		// 20:00 UTC on the 31st is 03:00 WIB on 1 January.
		assertThat(text).isEqualTo("Produk: Blouse Rara\nHarga: Rp 199.000 (diskon dari Rp 250.000, Flash Sale sampai 1 Januari 2027)");
	}

	@Test
	void writesRupiahLikeTheShop() {
		assertThat(ProductDocuments.rupiah(1250000)).isEqualTo("Rp 1.250.000");
		assertThat(ProductDocuments.rupiah(9000)).isEqualTo("Rp 9.000");
	}
}
