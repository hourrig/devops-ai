import { useEffect, useState } from "react";
import { listCloudAccounts } from "../lib/accounts";
import type { CloudAccount } from "../types/account";
import { useRentalState } from "../state/RentalContext";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { Select } from "../ui/Field";

export function AccountPicker({ onManageAccounts }: { onManageAccounts: () => void }) {
  const { state, dispatch } = useRentalState();
  const [accounts, setAccounts] = useState<CloudAccount[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    listCloudAccounts()
      .then((list) => {
        if (cancelled) return;
        setAccounts(list);
        if (!state.selectedAccountId && list.length > 0) {
          dispatch({ type: "ACCOUNT_SELECTED", accountId: list[0].id });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // Only fetch once on mount; re-selecting an account is a user action, not
    // something this effect should react to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loading) return null;

  return (
    <Card title="Account">
      {accounts.length === 0 ? (
        <p className="text-body-sm text-light-on-surface-variant">
          No AWS accounts yet.{" "}
          <button
            type="button"
            className="cursor-pointer text-light-primary underline"
            onClick={onManageAccounts}
          >
            Add one
          </button>
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-gutter-sm">
          <Select
            aria-label="Cloud provider account"
            className="min-w-[280px] px-gutter-md"
            value={state.selectedAccountId ?? ""}
            onChange={(e) => dispatch({ type: "ACCOUNT_SELECTED", accountId: e.target.value })}
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.label} ({account.region})
              </option>
            ))}
          </Select>
          <Button size="sm" onClick={onManageAccounts}>
            Manage Accounts
          </Button>
        </div>
      )}
    </Card>
  );
}
