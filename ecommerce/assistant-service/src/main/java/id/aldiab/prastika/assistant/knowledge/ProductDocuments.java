package id.aldiab.prastika.assistant.knowledge;

import id.aldiab.prastika.assistant.catalog.Product;
import id.aldiab.prastika.assistant.knowledge.KnowledgeDocument.Source;
import java.text.NumberFormat;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/** Writes a product as one document, in the shop's Indonesian, without stock (SPEC FR-1). */
public final class ProductDocuments {

	private static final Locale INDONESIAN = Locale.forLanguageTag("id-ID");
	private static final ZoneId JAKARTA = ZoneId.of("Asia/Jakarta");
	private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("d MMMM yyyy", INDONESIAN);

	private ProductDocuments() {
	}

	public static List<KnowledgeDocument> of(List<Product> products, Map<Long, String> categories) {
		return products.stream().map(p -> of(p, categories)).toList();
	}

	public static KnowledgeDocument of(Product product, Map<Long, String> categories) {
		StringBuilder text = new StringBuilder();
		text.append("Produk: ").append(product.name().strip()).append('\n');
		String category = product.categoryId() == null ? null : categories.get(product.categoryId());
		if (category != null) {
			text.append("Kategori: ").append(category).append('\n');
		}
		text.append("Harga: ").append(rupiah(product.price()));
		if (product.onSale()) {
			text.append(" (diskon dari ").append(rupiah(product.regularPrice()));
			if (product.sale() != null && product.sale().endsAt() != null) {
				text.append(", ").append(product.sale().flash() ? "Flash Sale " : "")
						.append("sampai ").append(DAY.format(product.sale().endsAt().atZoneSameInstant(JAKARTA)));
			}
			text.append(')');
		}
		text.append('\n');
		List<Product.Variant> variants = product.variants() == null ? List.of() : product.variants();
		Set<String> sizes = distinct(variants.stream().map(Product.Variant::size).toList());
		Set<String> colors = distinct(variants.stream().map(Product.Variant::color).toList());
		if (!sizes.isEmpty()) {
			text.append("Ukuran: ").append(String.join(", ", sizes)).append('\n');
		}
		if (!colors.isEmpty()) {
			text.append("Warna: ").append(String.join(", ", colors)).append('\n');
		}
		String description = product.description() == null ? "" : product.description().strip();
		if (!description.isEmpty()) {
			text.append("Deskripsi: ").append(description).append('\n');
		}
		return new KnowledgeDocument(Source.PRODUCT, Long.toString(product.id()), product.name().strip(),
				text.toString().strip());
	}

	/** "Rp 289.000", as the shop writes prices. */
	public static String rupiah(long amount) {
		return "Rp " + NumberFormat.getIntegerInstance(INDONESIAN).format(amount);
	}

	private static Set<String> distinct(List<String> values) {
		Set<String> out = new LinkedHashSet<>();
		values.stream().filter(Objects::nonNull).map(String::strip).filter(s -> !s.isEmpty()).forEach(out::add);
		return out;
	}
}
