package id.aldiab.prastika.assistant;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;
import org.springframework.scheduling.annotation.EnableScheduling;

/** RAG shopping assistant for the Prastika shop. See SPEC.md. */
@SpringBootApplication
@ConfigurationPropertiesScan
@EnableScheduling
public class AssistantApplication {

	public static void main(String[] args) {
		SpringApplication.run(AssistantApplication.class, args);
	}
}
