package id.aldiab.prastika.assistant.catalog;

import id.aldiab.prastika.assistant.config.AssistantProperties;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * A fixed catalog from a JSON file ({@code {"categories": [...], "products": [...]}}, in
 * catalog-service's shape), set with {@code ASSISTANT_CATALOG_FIXTURE}. The eval uses it so its
 * results don't change when the admin edits the live shop.
 */
@Component
@ConditionalOnExpression("!'${assistant.catalog-fixture:}'.isEmpty()")
public class FixtureCatalog implements Catalog {

	record File(List<Category> categories, List<Product> products) {
	}

	private final File file;

	public FixtureCatalog(AssistantProperties properties) {
		this.file = JsonMapper.builder().build().readValue(properties.catalogFixture().toFile(), File.class);
	}

	@Override
	public List<Product> products() {
		return file.products() == null ? List.of() : file.products();
	}

	@Override
	public Map<Long, String> categoryNames() {
		return file.categories() == null ? Map.of()
				: file.categories().stream().collect(Collectors.toMap(Category::id, Category::name, (a, b) -> a));
	}
}
