package id.aldiab.prastika.assistant.catalog;

import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpServer;
import id.aldiab.prastika.assistant.config.AssistantProperties;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Reads catalog-service's real response shapes (BUG-001). The bodies below are what its Go
 * handlers write: {@code GET /categories} and {@code GET /products} both wrap their list in an
 * object, and carry fields the index doesn't use.
 */
class CatalogClientTest {

	static final String CATEGORIES = """
			{"categories":[{"id":1,"name":"Gamis","created_at":"2026-11-01T08:00:00.123456Z","updated_at":"2026-11-01T08:00:00.123456Z"},\
			{"id":2,"name":"Hijab","created_at":"2026-11-01T08:00:00Z","updated_at":"2026-11-02T09:30:00Z"}]}
			""";

	static final String PRODUCTS = """
			{"products":[{"id":12,"category_id":1,"name":"Gamis Alya","description":"Wolfis premium.","price":289000,\
			"regular_price":289000,"variants":[{"id":31,"product_id":12,"size":"M","color":"Hitam","stock":4,\
			"created_at":"2026-11-01T08:00:00Z","updated_at":"2026-11-01T08:00:00Z"}],\
			"created_at":"2026-11-01T08:00:00Z","updated_at":"2026-11-01T08:00:00Z"},\
			{"id":13,"category_id":null,"name":"Blouse Rara","description":"","price":149000,"regular_price":179000,\
			"original_price":179000,"sale":{"price":149000,"starts_at":"2026-12-20T00:00:00+07:00",\
			"ends_at":"2026-12-31T23:59:00+07:00","flash":true,"quota":50,"sold":7},"variants":[],\
			"created_at":"2026-11-01T08:00:00Z","updated_at":"2026-12-20T00:00:00Z"}]}
			""";

	private HttpServer server;
	private CatalogClient client;

	@BeforeEach
	void setUp() throws IOException {
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		serve("/categories", CATEGORIES);
		serve("/products", PRODUCTS);
		server.start();
		String url = "http://127.0.0.1:" + server.getAddress().getPort();
		client = new CatalogClient(new AssistantProperties("0123456789abcdef0123456789abcdef", url, null, null, 4,
				0.62, Duration.ofMinutes(15), null, null));
	}

	@AfterEach
	void tearDown() {
		server.stop(0);
	}

	private void serve(String path, String body) {
		server.createContext(path, exchange -> {
			byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
			exchange.getResponseHeaders().set("Content-Type", "application/json");
			exchange.sendResponseHeaders(200, bytes.length);
			try (OutputStream out = exchange.getResponseBody()) {
				out.write(bytes);
			}
		});
	}

	@Test
	void readsCategoriesWrappedInAnObject() {
		assertThat(client.categoryNames()).isEqualTo(Map.of(1L, "Gamis", 2L, "Hijab"));
	}

	@Test
	void readsProductsWithSaleAndWithoutCategory() {
		List<Product> products = client.products();
		assertThat(products).extracting(Product::id).containsExactly(12L, 13L);
		assertThat(products.get(0).variants()).extracting(Product.Variant::size).containsExactly("M");
		Product rara = products.get(1);
		assertThat(rara.categoryId()).isNull();
		assertThat(rara.onSale()).isTrue();
		assertThat(rara.sale().flash()).isTrue();
		assertThat(rara.sale().endsAt()).isNotNull();
	}
}
