package com.flowback.service;

import com.flowback.dto.HealthResponse;
import org.junit.jupiter.api.Test;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class HealthServiceTest {

    @Test
    void returnsUpWhenDatabaseSelectOneSucceeds() throws Exception {
        DataSource dataSource = mock(DataSource.class);
        Connection connection = mock(Connection.class);
        PreparedStatement statement = mock(PreparedStatement.class);
        ResultSet resultSet = mock(ResultSet.class);
        DatabaseMetaData metaData = mock(DatabaseMetaData.class);

        when(dataSource.getConnection()).thenReturn(connection);
        when(connection.prepareStatement("SELECT 1")).thenReturn(statement);
        when(statement.executeQuery()).thenReturn(resultSet);
        when(resultSet.next()).thenReturn(true);
        when(resultSet.getInt(1)).thenReturn(1);
        when(connection.getMetaData()).thenReturn(metaData);
        when(metaData.getDatabaseProductName()).thenReturn("MySQL");
        when(metaData.getDatabaseProductVersion()).thenReturn("8.0.45");

        HealthService service = new HealthService(dataSource, "flowback-backend");
        HealthResponse response = service.checkHealth();

        assertThat(response.status()).isEqualTo("UP");
        assertThat(response.application()).isEqualTo("flowback-backend");
        assertThat(response.database().status()).isEqualTo("UP");
        assertThat(response.database().product()).isEqualTo("MySQL 8.0.45");
        assertThat(response.database().error()).isNull();
    }

    @Test
    void returnsDownWhenDatabaseConnectionFails() throws Exception {
        DataSource dataSource = mock(DataSource.class);
        when(dataSource.getConnection()).thenThrow(new SQLException("Connection refused"));

        HealthService service = new HealthService(dataSource, "flowback-backend");
        HealthResponse response = service.checkHealth();

        assertThat(response.status()).isEqualTo("DOWN");
        assertThat(response.database().status()).isEqualTo("DOWN");
        assertThat(response.database().error()).isEqualTo("Database connectivity check failed");
    }
}
