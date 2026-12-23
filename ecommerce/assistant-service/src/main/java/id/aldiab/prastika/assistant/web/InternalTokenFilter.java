package id.aldiab.prastika.assistant.web;

import id.aldiab.prastika.assistant.config.AssistantProperties;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/** Lets only callers with {@code Authorization: Bearer <INTERNAL_TOKEN>} reach {@code /v1} (SPEC NFR-4). */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 10)
public class InternalTokenFilter extends OncePerRequestFilter {

	private final byte[] expected;

	public InternalTokenFilter(AssistantProperties properties) {
		this.expected = ("Bearer " + properties.internalToken()).getBytes(StandardCharsets.UTF_8);
	}

	@Override
	protected boolean shouldNotFilter(HttpServletRequest request) {
		return !request.getRequestURI().startsWith("/v1/");
	}

	@Override
	protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
			throws ServletException, IOException {
		String header = request.getHeader(HttpHeaders.AUTHORIZATION);
		byte[] given = header == null ? new byte[0] : header.getBytes(StandardCharsets.UTF_8);
		// Constant time, so the answer's timing tells nothing about the token.
		if (!MessageDigest.isEqual(expected, given)) {
			response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
			response.setContentType(MediaType.APPLICATION_JSON_VALUE);
			response.getWriter().write("{\"error\":\"unauthorized\"}");
			return;
		}
		chain.doFilter(request, response);
	}
}
