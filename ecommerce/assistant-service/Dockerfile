# Build: Maven on Temurin 25. Dependencies are cached in their own layer.
FROM maven:3.9-eclipse-temurin-25 AS build
WORKDIR /src
COPY pom.xml .
RUN mvn -B -q dependency:go-offline
COPY src src
RUN mvn -B -q -DskipTests package && java -Djarmode=tools -jar target/assistant-service.jar extract --layers --launcher --destination /layers

# Run: JRE only, as a non-root user.
FROM eclipse-temurin:25-jre-alpine
RUN addgroup -S app && adduser -S -G app -u 1000 app
WORKDIR /app
COPY --from=build /layers/dependencies/ ./
COPY --from=build /layers/spring-boot-loader/ ./
COPY --from=build /layers/snapshot-dependencies/ ./
COPY --from=build /layers/application/ ./
COPY knowledge knowledge
USER app
EXPOSE 8080 9091
# 75% of the container's memory limit for the heap (SPEC NFR-3).
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75", "-XX:+ExitOnOutOfMemoryError", "org.springframework.boot.loader.launch.JarLauncher"]
