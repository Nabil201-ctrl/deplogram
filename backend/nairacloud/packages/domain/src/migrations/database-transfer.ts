import { AppError } from '@nairacloud/common';
import { shQuote } from './remote-paths';

export type DatabaseConnection = {
  engine: 'postgresql' | 'mysql' | 'mongodb' | 'redis';
  host: string;
  port: number;
  username: string;
  password: string;
  database: string;
};

const DEFAULT_PORTS: Record<DatabaseConnection['engine'], number> = {
  postgresql: 5432,
  mysql: 3306,
  mongodb: 27017,
  redis: 6379,
};

export function parseDatabaseUrl(raw: string): DatabaseConnection {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new AppError('MIGRATION_DATABASE_URL_INVALID', 'Database URL is not valid', 400);
  }
  const protocol = url.protocol.replace(':', '');
  const engine: DatabaseConnection['engine'] =
    protocol === 'postgres' || protocol === 'postgresql'
      ? 'postgresql'
      : protocol === 'mysql'
        ? 'mysql'
        : protocol === 'mongodb' || protocol === 'mongodb+srv'
          ? 'mongodb'
          : protocol === 'redis' || protocol === 'rediss'
            ? 'redis'
            : 'postgresql';

  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!database) {
    throw new AppError(
      'MIGRATION_DATABASE_URL_INVALID',
      'Database URL is missing a database name',
      400,
    );
  }
  return {
    engine,
    host: url.hostname || '127.0.0.1',
    port: Number(url.port) || DEFAULT_PORTS[engine],
    username: decodeURIComponent(url.username || 'root'),
    password: decodeURIComponent(url.password || ''),
    database,
  };
}

/** Read the connection string out of a .env file body without logging values. */
export function readEnvValue(content: string, key: string): string | undefined {
  const re = new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, 'm');
  const match = re.exec(content);
  if (!match) return undefined;
  let value = match[1].trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  return value;
}

export function rewriteEnvValue(content: string, key: string, value: string): string {
  const line = `${key}=${value}`;
  const re = new RegExp(`^\\s*${key}\\s*=.*$`, 'm');
  if (re.test(content)) return content.replace(re, line);
  const suffix = content.endsWith('\n') || content.length === 0 ? '' : '\n';
  return `${content}${suffix}${line}\n`;
}

export function localDatabaseUrl(conn: DatabaseConnection): string {
  if (conn.engine === 'postgresql') {
    return `postgres://${encodeURIComponent(conn.username)}:${encodeURIComponent(
      conn.password,
    )}@127.0.0.1:5432/${encodeURIComponent(conn.database)}`;
  }
  if (conn.engine === 'mysql') {
    return `mysql://root:${encodeURIComponent(conn.password)}@127.0.0.1:3306/${encodeURIComponent(
      conn.database,
    )}`;
  }
  if (conn.engine === 'redis') {
    return conn.password
      ? `redis://:${encodeURIComponent(conn.password)}@127.0.0.1:6379`
      : 'redis://127.0.0.1:6379';
  }
  return `mongodb://${encodeURIComponent(conn.username)}:${encodeURIComponent(
    conn.password,
  )}@127.0.0.1:27017/${encodeURIComponent(conn.database)}`;
}

export function dumpCommand(conn: DatabaseConnection): string {
  const host = shQuote(conn.host);
  const user = shQuote(conn.username);
  const db = shQuote(conn.database);
  const password = shQuote(conn.password);
  if (conn.engine === 'postgresql') {
    return `PGPASSWORD=${password} pg_dump --no-owner --no-privileges --clean --if-exists -h ${host} -p ${conn.port} -U ${user} ${db}`;
  }
  if (conn.engine === 'mysql') {
    return `MYSQL_PWD=${password} mysqldump --single-transaction --quick --no-tablespaces -h ${host} -P ${conn.port} -u ${user} ${db}`;
  }
  throw new AppError(
    'MIGRATION_DATABASE_UNSUPPORTED',
    `${conn.engine} dump is not automated yet`,
    400,
  );
}

export function managedDatabaseRunCommand(conn: DatabaseConnection, instanceId: string): string {
  const name = `nc-${instanceId}-${conn.engine === 'postgresql' ? 'postgres' : conn.engine}`;
  const user = shQuote(conn.username);
  const password = shQuote(conn.password);
  const db = shQuote(conn.database);
  if (conn.engine === 'postgresql') {
    return (
      `docker rm -f ${name} 2>/dev/null || true; ` +
      `docker run -d --name ${name} --network container:nc-${instanceId} ` +
      `-v ${name}-data:/var/lib/postgresql/data ` +
      `-e POSTGRES_USER=${user} -e POSTGRES_PASSWORD=${password} -e POSTGRES_DB=${db} ` +
      `--restart unless-stopped postgres:16`
    );
  }
  if (conn.engine === 'mysql') {
    return (
      `docker rm -f ${name} 2>/dev/null || true; ` +
      `docker run -d --name ${name} --network container:nc-${instanceId} ` +
      `-v ${name}-data:/var/lib/mysql ` +
      `-e MYSQL_ROOT_PASSWORD=${password} -e MYSQL_DATABASE=${db} ` +
      `--restart unless-stopped mysql:8`
    );
  }
  if (conn.engine === 'redis') {
    return (
      `docker rm -f ${name} 2>/dev/null || true; ` +
      `docker run -d --name ${name} --network container:nc-${instanceId} ` +
      `-v ${name}-data:/data --restart unless-stopped redis:7 ` +
      `redis-server${conn.password ? ` --requirepass ${password}` : ''}`
    );
  }
  throw new AppError('MIGRATION_DATABASE_UNSUPPORTED', 'MongoDB is not automated yet', 400);
}

export function restoreCommand(conn: DatabaseConnection, instanceId: string): string {
  const container =
    conn.engine === 'postgresql'
      ? `nc-${instanceId}-postgres`
      : conn.engine === 'mysql'
        ? `nc-${instanceId}-mysql`
        : `nc-${instanceId}-redis`;
  if (conn.engine === 'postgresql') {
    return `docker exec -i -e PGPASSWORD=${shQuote(conn.password)} ${container} psql -v ON_ERROR_STOP=1 -U ${shQuote(
      conn.username,
    )} -d ${shQuote(conn.database)}`;
  }
  if (conn.engine === 'mysql') {
    return `docker exec -i ${container} sh -c ${shQuote(
      `MYSQL_PWD=${shQuote(conn.password)} mysql -uroot ${shQuote(conn.database)}`,
    )}`;
  }
  throw new AppError(
    'MIGRATION_DATABASE_UNSUPPORTED',
    `${conn.engine} restore is not automated yet`,
    400,
  );
}

export function databaseContainerName(conn: DatabaseConnection, instanceId: string): string {
  if (conn.engine === 'postgresql') return `nc-${instanceId}-postgres`;
  if (conn.engine === 'mysql') return `nc-${instanceId}-mysql`;
  return `nc-${instanceId}-${conn.engine}`;
}
