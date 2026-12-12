import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import type { Notifier } from "./notifier.ts";

export const now = () => new Date().toISOString();

let savepoints = 0;

/**
 * Run `fn` in an immediate transaction on `db`, rolling back when it throws.
 * Inside another transaction it runs in a savepoint of it: what `fn` wrote
 * is undone when it throws, and kept or undone with the outer transaction.
 */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  if (db.isTransaction) {
    const name = `nested_${++savepoints}`;
    db.exec(`SAVEPOINT ${name}`);
    try {
      const value = fn();
      db.exec(`RELEASE ${name}`);
      return value;
    } catch (error) {
      db.exec(`ROLLBACK TO ${name}`);
      db.exec(`RELEASE ${name}`);
      throw error;
    }
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = fn();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * Typed statements on the shared connection. Writes notify nothing by
 * themselves: each write method notifies its channels explicitly.
 */
export abstract class Repository {
  protected readonly db: DatabaseSync;
  protected readonly notifier: Notifier;

  constructor(db: DatabaseSync, notifier: Notifier) {
    this.db = db;
    this.notifier = notifier;
  }

  protected all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }
  protected get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }
  /** Run a write; returns the last inserted rowid. */
  protected run(sql: string, ...params: SQLInputValue[]): number {
    return Number(this.db.prepare(sql).run(...params).lastInsertRowid);
  }
}
