# Build: Maven on Temurin 25. Dependencies are cached in their own layer.
FROM maven:3.9-eclipse-temurin-25 AS build
WORKDIR /src
COPY pom.xml .
RUN mvn -B -q dependency:go-offline
COPY src src
RUN mvn -B -q -DskipTests package && java -Djarmode=tools -jar target/assistant-service.jar extract --layers --launcher --destination /layers

# Run: JRE only, as a non-root user. glibc, not Alpine's musl: musl can't send EDNS, and
# without it the office router's DNS answers don't fit and Gemini can't be found (BUG-001).
# The Deployment adds "options edns0" to resolv.conf.
FROM eclipse-temurin:25-jre
RUN userdel --remove ubuntu && useradd --system --uid 1000 --user-group --no-create-home app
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
