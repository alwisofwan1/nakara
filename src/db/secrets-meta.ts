// When each secret was set through Nakara (#243). Names only, never a value.
import { now, Repository } from "./repository.ts";

export class SecretsMetaRepository extends Repository {
  /** When each secret was last set through Nakara, by name. */
  setTimes(): Map<string, string> {
    return new Map(
      this.all<{ name: string; set_at: string }>(
        "SELECT name, set_at FROM secrets_meta",
      ).map((r) => [r.name, r.set_at]),
    );
  }

  markSet(name: string, at = now()): void {
    this.run(
      "INSERT INTO secrets_meta (name, set_at) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET set_at = excluded.set_at",
      name,
      at,
    );
  }

  forget(name: string): void {
    this.run("DELETE FROM secrets_meta WHERE name = ?", name);
  }
}
