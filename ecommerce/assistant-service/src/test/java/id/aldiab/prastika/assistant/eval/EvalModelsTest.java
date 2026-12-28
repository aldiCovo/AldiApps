package id.aldiab.prastika.assistant.eval;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.net.http.HttpClient;
import org.junit.jupiter.api.Test;

class EvalModelsTest {

	/** A moving or preview name could change the answers in production without any commit (CR-001). */
	@Test
	void defaultModelsAreStableNames() throws IOException {
		for (String variable : new String[] { EvalModels.CHAT, EvalModels.EMBEDDING }) {
			assertThat(EvalModels.defaults(variable)).as("the one default of %s in application.yaml", variable).hasSize(1)
					.allSatisfy(name -> assertThat(name).doesNotEndWith("-latest").doesNotContain("-preview", "-exp"));
		}
	}

	@Test
	void anUnreadableVersionIsUnknown() {
		assertThat(EvalModels.parseVersion("{\"name\":\"models/x\",\"version\":\"3.5-flash-lite-07-2026\"}"))
				.isEqualTo("3.5-flash-lite-07-2026");
		assertThat(EvalModels.parseVersion("{\"name\":\"models/x\"}")).isEqualTo("unknown");
		assertThat(EvalModels.parseVersion("<html>")).isEqualTo("unknown");
		assertThat(EvalModels.version(HttpClient.newHttpClient(), "", "x")).isEqualTo("unknown");
	}
}
