package id.aldiab.prastika.assistant.catalog;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.time.OffsetDateTime;
import java.util.List;

/**
 * A product as catalog-service answers it. Only the fields the index uses are read: stock is left
 * out on purpose, because it changes too fast for an index (SPEC FR-1).
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public record Product(
		long id,
		@JsonProperty("category_id") Long categoryId,
		String name,
		String description,
		long price,
		@JsonProperty("regular_price") long regularPrice,
		Sale sale,
		List<Variant> variants) {

	@JsonIgnoreProperties(ignoreUnknown = true)
	public record Variant(String size, String color) {
	}

	@JsonIgnoreProperties(ignoreUnknown = true)
	public record Sale(
			long price,
			@JsonProperty("starts_at") OffsetDateTime startsAt,
			@JsonProperty("ends_at") OffsetDateTime endsAt,
			boolean flash) {
	}

	/** Whether the price customers pay now is a sale price. */
	public boolean onSale() {
		return price < regularPrice;
	}
}
