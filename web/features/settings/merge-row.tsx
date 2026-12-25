import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useToast } from "../../app/toast";
import { factorySettingsQuery, saveLimits } from "../../lib/api";

/** Whether merges follow the repository's rules only, or may use admin rights. */
export function MergeRow({
  slug,
  adminMerge,
}: {
  slug: string;
  adminMerge: boolean;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (on: boolean) => saveLimits(slug, { adminMerge: on }),
    onSuccess: (limits, on) => {
      client.setQueryData(
        factorySettingsQuery(slug).queryKey,
        (current) => current && { ...current, limits },
      );
      void client.invalidateQueries({ queryKey: ["factories", slug] });
      toast({
        title: "Merging saved",
        description: on
          ? "You can now confirm a merge with admin rights."
          : "Merges follow the repository's rules.",
        tone: "ok",
      });
    },
  });
  const on = save.isPending ? save.variables : adminMerge;
  return (
    <div className="box-row grid gap-2">
      <span className="field-label">Merging</span>
      <label className="switch-field">
        <span>Allow merges with admin rights</span>
        <input
          type="checkbox"
          role="switch"
          className="automation-switch"
          aria-checked={on}
          checked={on}
          disabled={save.isPending}
          onChange={(e) => save.mutate(e.target.checked)}
        />
      </label>
      <p className="text-muted">
        Off: merges always follow the repository's rules on GitHub. On: when
        GitHub needs an approval, you can confirm the merge without it. You
        still confirm each merge, and CI must pass. It applies at once.
      </p>
      {save.error && (
        <p className="form-error" role="alert">
          {save.error.message}
        </p>
      )}
    </div>
  );
}
