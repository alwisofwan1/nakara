import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { transaction } from "./repository.ts";

function db() {
  const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE t (v TEXT)");
  return d;
}
const values = (d: DatabaseSync) =>
  d
    .prepare("SELECT v FROM t ORDER BY rowid")
    .all()
    .map((r) => r.v);

test("a transaction inside another joins it: kept with it, undone with it", () => {
  const d = db();
  transaction(d, () => {
    d.exec("INSERT INTO t VALUES ('outer')");
    transaction(d, () => d.exec("INSERT INTO t VALUES ('inner')"));
  });
  assert.deepEqual(values(d), ["outer", "inner"]);
  assert.throws(() =>
    transaction(d, () => {
      transaction(d, () => d.exec("INSERT INTO t VALUES ('lost')"));
      throw new Error("outer fails");
    }),
  );
  assert.deepEqual(values(d), ["outer", "inner"]);
  assert.equal(d.isTransaction, false);
});

test("an inner transaction that throws undoes only its own writes", () => {
  const d = db();
  transaction(d, () => {
    d.exec("INSERT INTO t VALUES ('kept')");
    assert.throws(() =>
      transaction(d, () => {
        d.exec("INSERT INTO t VALUES ('undone')");
        throw new Error("inner fails");
      }),
    );
  });
  assert.deepEqual(values(d), ["kept"]);
});
