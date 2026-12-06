# Multi-stage production Dockerfile for FlowBack Backend (Java 25 + Spring Boot 4)
FROM maven:3.9-eclipse-temurin-25 AS build
WORKDIR /app

# Download dependencies separately for layer caching
COPY pom.xml .
RUN mvn -B -q dependency:go-offline

# Build executable Spring Boot JAR
COPY src ./src
RUN mvn -B clean package -DskipTests

FROM eclipse-temurin:25-jre
WORKDIR /app

# Run as non-root user
RUN groupadd --system --gid 1001 appgroup \
    && useradd --system --uid 1001 --gid appgroup --no-create-home appuser

COPY --from=build /app/target/flowback-backend-0.0.1-SNAPSHOT.jar /app/app.jar
RUN chown appuser:appgroup /app/app.jar

USER appuser

# Spring Boot binds server.port=${PORT:${SERVER_PORT:8080}} from application.yml
EXPOSE 8080

ENTRYPOINT ["sh", "-c", "exec java ${JAVA_OPTS:-} -jar /app/app.jar"]
