// Kết nối SQL Server bằng gói mssql (driver thuần JavaScript, không cần ODBC).
import sql from "mssql";
import type { Query, SqlSession } from "./mssql";

export interface MssqlSettings {
  server: string; // "máy,cổng" | "máy\\instance" | "máy"
  database: string;
  user: string;
  password: string;
  trustCert: boolean;
}

export function mssqlConnect(s: MssqlSettings): () => Promise<SqlSession> {
  const [address, port] = s.server.split(",").map((x) => x.trim());
  const [host, instanceName] = address.split("\\");

  return async () => {
    const pool = new sql.ConnectionPool({
      server: host,
      port: port ? Number(port) : undefined,
      database: s.database,
      user: s.user,
      password: s.password,
      connectionTimeout: 10_000,
      requestTimeout: 120_000,
      pool: { max: 2, min: 0 },
      options: { encrypt: true, trustServerCertificate: s.trustCert, instanceName },
    });
    pool.on("error", (e: Error) => console.warn(`SQL Server: ${e.message}`));
    await pool.connect();

    const run = async (request: sql.Request, text: string, params: Record<string, string> = {}) => {
      for (const [name, value] of Object.entries(params)) request.input(name, sql.NVarChar(sql.MAX), value);
      return (await request.query(text)).recordset ?? [];
    };

    return {
      query: (text, params) => run(pool.request(), text, params),
      async transaction<T>(fn: (query: Query) => Promise<T>) {
        const tx = new sql.Transaction(pool);
        await tx.begin();
        try {
          const result = await fn((text, params) => run(new sql.Request(tx), text, params));
          await tx.commit();
          return result;
        } catch (e) {
          await tx.rollback().catch(() => {});
          throw e;
        }
      },
      close: () => pool.close(),
    };
  };
}
