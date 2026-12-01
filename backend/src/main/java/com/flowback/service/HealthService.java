package com.flowback.service;

import com.flowback.dto.HealthResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;

@Service
public class HealthService {

    private final DataSource dataSource;
    private final String applicationName;

    public HealthService(
            DataSource dataSource,
            @Value("${spring.application.name:flowback-backend}") String applicationName
    ) {
        this.dataSource = dataSource;
        this.applicationName = applicationName;
    }

    public HealthResponse checkHealth() {
        try (Connection connection = dataSource.getConnection();
             PreparedStatement statement = connection.prepareStatement("SELECT 1");
             ResultSet resultSet = statement.executeQuery()) {

            if (resultSet.next() && resultSet.getInt(1) == 1) {
                DatabaseMetaData metaData = connection.getMetaData();
                String product = metaData.getDatabaseProductName() + " " + metaData.getDatabaseProductVersion();

                return new HealthResponse(
                        "UP",
                        applicationName,
                        new HealthResponse.DatabaseHealth("UP", product, null),
                        Instant.now()
                );
            }

            return new HealthResponse(
                    "DOWN",
                    applicationName,
                    new HealthResponse.DatabaseHealth("DOWN", null, "Database ping returned no result"),
                    Instant.now()
            );
        } catch (SQLException ex) {
            return new HealthResponse(
                    "DOWN",
                    applicationName,
                    new HealthResponse.DatabaseHealth("DOWN", null, "Database connectivity check failed"),
                    Instant.now()
            );
        }
    }
}
