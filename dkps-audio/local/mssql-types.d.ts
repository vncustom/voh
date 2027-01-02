// Gói mssql không kèm kiểu TypeScript; khai báo đúng phần mssql-driver.ts dùng.
// (Không đặt tên mssql.d.ts: trùng tên với mssql.ts thì TypeScript bỏ qua file này.)
declare module "mssql" {
  namespace sql {
    class ConnectionPool {
      constructor(config: object);
      connect(): Promise<ConnectionPool>;
      request(): Request;
      on(event: "error", handler: (e: Error) => void): ConnectionPool;
      close(): Promise<void>;
    }
    class Transaction {
      constructor(pool: ConnectionPool);
      begin(): Promise<void>;
      commit(): Promise<void>;
      rollback(): Promise<void>;
    }
    class Request {
      constructor(parent?: Transaction);
      input(name: string, type: unknown, value: unknown): Request;
      query(text: string): Promise<{ recordset?: Record<string, unknown>[] }>;
    }
    const NVarChar: (length: unknown) => unknown;
    const MAX: unknown;
  }
  export default sql;
}
