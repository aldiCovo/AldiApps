package id.aldiab.prastika.assistant.web;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.time.Duration;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.event.Level;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.servlet.HandlerMapping;

/**
 * The same request metrics and log line as the Go services' metrics.go (STANDARDS §3), so the
 * Toko dashboard and the ErrorLogsSpike alert see this service like the others:
 * {@code http_requests_total{route,code}}, {@code http_request_duration_seconds{route}}, and one
 * JSON line per request with {@code method}, {@code path}, {@code route}, {@code status} and {@code ms}.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class RequestMetricsFilter extends OncePerRequestFilter {

	private static final Logger log = LoggerFactory.getLogger("request");
	private static final Set<String> PROBES = Set.of("/healthz", "/readyz");
	/** Prometheus's default buckets, which the Go services use. */
	private static final Duration[] BUCKETS = {
			Duration.ofMillis(5), Duration.ofMillis(10), Duration.ofMillis(25), Duration.ofMillis(50),
			Duration.ofMillis(100), Duration.ofMillis(250), Duration.ofMillis(500), Duration.ofSeconds(1),
			Duration.ofMillis(2500), Duration.ofSeconds(5), Duration.ofSeconds(10) };
	private static final int MAX_PATH = 200;

	private final MeterRegistry registry;

	public RequestMetricsFilter(MeterRegistry registry) {
		this.registry = registry;
	}

	@Override
	protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
			throws ServletException, IOException {
		long start = System.nanoTime();
		try {
			chain.doFilter(request, response);
		} finally {
			long nanos = System.nanoTime() - start;
			Object pattern = request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE);
			String route = pattern == null ? "unmatched" : request.getMethod() + " " + pattern;
			int status = response.getStatus();

			Counter.builder("http.requests")
					.tags("route", route, "code", Integer.toString(status))
					.register(registry)
					.increment();
			Timer.builder("http.request.duration")
					.tag("route", route)
					.serviceLevelObjectives(BUCKETS)
					.register(registry)
					.record(Duration.ofNanos(nanos));

			String path = request.getRequestURI();
			if (!PROBES.contains(path)) {
				// Only the path, never the query, which could hold a question or a token.
				log.atLevel(status >= 500 ? Level.ERROR : Level.INFO)
						.addKeyValue("method", request.getMethod())
						.addKeyValue("path", path.length() > MAX_PATH ? path.substring(0, MAX_PATH) : path)
						.addKeyValue("route", route)
						.addKeyValue("status", status)
						.addKeyValue("ms", nanos / 1_000_000)
						.log("request");
			}
		}
	}
}
