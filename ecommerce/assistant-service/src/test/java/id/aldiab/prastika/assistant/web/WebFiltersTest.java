package id.aldiab.prastika.assistant.web;

import static org.assertj.core.api.Assertions.assertThat;

import id.aldiab.prastika.assistant.config.AssistantProperties;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.io.IOException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.concurrent.TimeoutException;
import jakarta.servlet.ServletException;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.servlet.HandlerMapping;

class WebFiltersTest {

	private static final String TOKEN = "0123456789abcdef0123456789abcdef";
	private static final AssistantProperties PROPERTIES = new AssistantProperties(TOKEN, "http://catalog",
			null, Path.of("knowledge/faq"), 4, 0.55, Duration.ofMinutes(15), null, null);

	@Test
	void refusesV1WithoutTheToken() throws ServletException, IOException {
		InternalTokenFilter filter = new InternalTokenFilter(PROPERTIES);

		MockHttpServletResponse none = run(filter, request("/v1/retrieve", null));
		MockHttpServletResponse wrong = run(filter, request("/v1/retrieve", "Bearer nope"));
		MockHttpServletResponse right = run(filter, request("/v1/retrieve", "Bearer " + TOKEN));
		MockHttpServletResponse probe = run(filter, request("/readyz", null));

		assertThat(none.getStatus()).isEqualTo(401);
		assertThat(none.getContentAsString()).isEqualTo("{\"error\":\"unauthorized\"}");
		assertThat(wrong.getStatus()).isEqualTo(401);
		assertThat(right.getStatus()).isEqualTo(200);
		assertThat(probe.getStatus()).isEqualTo(200);
	}

	@Test
	void countsRequestsByRouteLikeTheGoServices() throws ServletException, IOException {
		SimpleMeterRegistry registry = new SimpleMeterRegistry();
		RequestMetricsFilter filter = new RequestMetricsFilter(registry);
		MockHttpServletRequest matched = request("/v1/retrieve", null);
		matched.setMethod("POST");
		matched.setAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE, "/v1/retrieve");

		run(filter, matched);
		run(filter, request("/nowhere", null));

		assertThat(registry.get("http.requests").tags("route", "POST /v1/retrieve", "code", "200").counter().count())
				.isEqualTo(1);
		assertThat(registry.get("http.requests").tags("route", "unmatched").counter().count()).isEqualTo(1);
		assertThat(registry.get("http.request.duration").tags("route", "POST /v1/retrieve").timer().count())
				.isEqualTo(1);
	}

	@Test
	void tellsQuotaAndTimeoutsFromOtherFailures() {
		assertThat(ProviderErrors.classify(new RuntimeException("wrapped",
				new IllegalStateException("429 RESOURCE_EXHAUSTED: quota exceeded")))).isEqualTo(ProviderErrors.QUOTA);
		assertThat(ProviderErrors.classify(new RuntimeException(new TimeoutException()))).isEqualTo(ProviderErrors.TIMEOUT);
		assertThat(ProviderErrors.classify(new IllegalArgumentException("bad input"))).isEqualTo(ProviderErrors.OTHER);
	}

	private static MockHttpServletRequest request(String path, String authorization) {
		MockHttpServletRequest request = new MockHttpServletRequest("GET", path);
		if (authorization != null) {
			request.addHeader("Authorization", authorization);
		}
		return request;
	}

	private static MockHttpServletResponse run(jakarta.servlet.Filter filter, MockHttpServletRequest request)
			throws ServletException, IOException {
		MockHttpServletResponse response = new MockHttpServletResponse();
		filter.doFilter(request, response, new MockFilterChain());
		return response;
	}
}
