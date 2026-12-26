import { useEffect, useState } from "react";
import { listCloudAccounts } from "../lib/accounts";
import { CLOUD_ACCOUNTS_CHANGED } from "../lib/events";
import { listHfAccounts, type HfAccount } from "../lib/llm";
import type { CloudAccount } from "../types/account";
import { useRentalState } from "../state/RentalContext";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { Select } from "../ui/Field";

export function AccountPicker({
  onManageAccounts,
  allowHuggingFace = false,
}: {
  onManageAccounts: () => void;
  // Only LLM projects can run on a Hugging Face account.
  allowHuggingFace?: boolean;
}) {
  const { state, dispatch } = useRentalState();
  const [accounts, setAccounts] = useState<CloudAccount[]>([]);
  const [hfAccounts, setHfAccounts] = useState<HfAccount[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      Promise.all([
        listCloudAccounts(),
        allowHuggingFace ? listHfAccounts().catch(() => []) : Promise.resolve([]),
      ])
        .then(([aws, hf]) => {
          if (cancelled) return;
          setAccounts(aws);
          setHfAccounts(hf);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    void load();
    window.addEventListener(CLOUD_ACCOUNTS_CHANGED, load);
    return () => {
      cancelled = true;
      window.removeEventListener(CLOUD_ACCOUNTS_CHANGED, load);
    };
  }, [allowHuggingFace]);

  // Keeps the selection valid: after the lists load or change, and when a
  // project restores a choice whose account has since been removed.
  const { selectedAccountId, selectedHfAccountId } = state;
  useEffect(() => {
    if (loading) return;
    if (selectedHfAccountId) {
      if (!hfAccounts.some((a) => a.id === selectedHfAccountId)) {
        dispatch({ type: "HF_ACCOUNT_SELECTED", accountId: null });
      }
      return;
    }
    if (accounts.some((a) => a.id === selectedAccountId)) return;
    if (accounts.length > 0) {
      dispatch({ type: "ACCOUNT_SELECTED", accountId: accounts[0].id });
    } else if (hfAccounts.length > 0) {
      dispatch({ type: "HF_ACCOUNT_SELECTED", accountId: hfAccounts[0].id });
    }
  }, [loading, accounts, hfAccounts, selectedAccountId, selectedHfAccountId, dispatch]);

  function select(id: string) {
    const type = hfAccounts.some((a) => a.id === id) ? "HF_ACCOUNT_SELECTED" : "ACCOUNT_SELECTED";
    dispatch({ type, accountId: id });
  }

  if (loading) return null;

  return (
    <Card title="Account">
      {accounts.length + hfAccounts.length === 0 ? (
        <p className="text-body-sm text-light-on-surface-variant">
          No provider accounts yet.{" "}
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
            aria-label="Provider account"
            className="min-w-[280px] px-gutter-md"
            value={state.selectedHfAccountId ?? state.selectedAccountId ?? ""}
            onChange={(e) => select(e.target.value)}
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.label} (AWS · {account.region})
              </option>
            ))}
            {hfAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.label} (Hugging Face · @{account.name})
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
