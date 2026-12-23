package id.aldiab.prastika.assistant.catalog;

import id.aldiab.prastika.assistant.config.AssistantProperties;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

/** Reads products and categories from catalog-service's open routes. Off when a fixture file is set. */
@Component
@ConditionalOnExpression("'${assistant.catalog-fixture:}'.isEmpty()")
public class CatalogClient implements Catalog {

	/** catalog-service's largest page. */
	static final int PAGE_SIZE = 100;
	/** Stops a runaway loop if the catalog ever keeps answering full pages. */
	static final int MAX_PAGES = 200;

	private final RestClient http;

	public CatalogClient(AssistantProperties properties) {
		HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
		JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(client);
		factory.setReadTimeout(Duration.ofSeconds(10));
		this.http = RestClient.builder().baseUrl(properties.catalogUrl()).requestFactory(factory).build();
	}

	/** Every product with its variants, page by page. */
	@Override
	public List<Product> products() {
		List<Product> all = new ArrayList<>();
		for (int page = 0; page < MAX_PAGES; page++) {
			ProductPage body = http.get()
					.uri("/products?limit={limit}&offset={offset}", PAGE_SIZE, page * PAGE_SIZE)
					.retrieve()
					.body(ProductPage.class);
			List<Product> products = body == null || body.products() == null ? List.of() : body.products();
			all.addAll(products);
			if (products.size() < PAGE_SIZE) {
				return all;
			}
		}
		throw new IllegalStateException("catalog-service returned more than " + MAX_PAGES + " pages");
	}

	/** Category names by id. */
	@Override
	public Map<Long, String> categoryNames() {
		CategoryList body = http.get().uri("/categories").retrieve().body(CategoryList.class);
		if (body == null || body.categories() == null) {
			return Map.of();
		}
		return body.categories().stream().collect(Collectors.toMap(Category::id, Category::name, (a, b) -> a));
	}

	/** {@code GET /products}: {@code {"products": [...]}}. */
	record ProductPage(List<Product> products) {
	}

	/** {@code GET /categories}: {@code {"categories": [...]}}, not a bare array (BUG-001). */
	record CategoryList(List<Category> categories) {
	}
}
