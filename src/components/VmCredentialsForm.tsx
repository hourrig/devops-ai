import { useRentalState } from "../state/RentalContext";
import { Field, Input } from "../ui/Field";

// Sets the Linux OS account (login + sudo password) Ansible creates on the
// VM — not SSH auth, which is always keypair-only. Shown at rental start so
// the account exists before provisioning begins.
export function VmCredentialsForm() {
  const { state, dispatch } = useRentalState();

  function update(vmUsername: string, vmPassword: string) {
    dispatch({ type: "VM_CREDENTIALS_CHANGED", vmUsername, vmPassword });
  }

  return (
    <div className="flex flex-wrap items-center gap-gutter-md">
      <Field label="VM username">
        <Input
          type="text"
          className="w-40"
          value={state.vmUsername}
          onChange={(e) => update(e.target.value, state.vmPassword)}
          placeholder="e.g. dev"
          autoComplete="off"
        />
      </Field>
      <Field label="VM password">
        <Input
          type="password"
          className="w-40"
          value={state.vmPassword}
          onChange={(e) => update(state.vmUsername, e.target.value)}
          placeholder="Login + sudo password"
          autoComplete="new-password"
        />
      </Field>
    </div>
  );
}
