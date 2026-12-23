package id.aldiab.prastika.assistant.web;

import id.aldiab.prastika.assistant.index.IndexService;
import id.aldiab.prastika.assistant.index.IndexStateRepository;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** The kubelet's probes (STANDARDS §3). Neither needs a token. */
@RestController
public class HealthController {

	private final IndexService index;
	private final IndexStateRepository state;

	public HealthController(IndexService index, IndexStateRepository state) {
		this.index = index;
		this.state = state;
	}

	@GetMapping("/healthz")
	public Map<String, String> healthz() {
		return Map.of("status", "ok");
	}

	/** Ready once the first sync finished and the database answers. */
	@GetMapping("/readyz")
	public ResponseEntity<Map<String, String>> readyz() {
		if (!index.ready()) {
			return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of("status", "indexing"));
		}
		try {
			state.ping();
		} catch (RuntimeException e) {
			return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of("status", "database unreachable"));
		}
		return ResponseEntity.ok(Map.of("status", "ready"));
	}
}
