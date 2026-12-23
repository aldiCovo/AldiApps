package id.aldiab.prastika.assistant.catalog;

import java.util.List;
import java.util.Map;

/** Where products come from: catalog-service in the cluster, or a fixture file for the eval (SPEC §11). */
public interface Catalog {

	/** Every product with its variants. */
	List<Product> products();

	/** Category names by id. */
	Map<Long, String> categoryNames();
}
