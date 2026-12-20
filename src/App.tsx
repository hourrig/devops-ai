import { useState } from "react";
import { RentalProvider } from "./state/RentalContext";
import { WorkspaceScreen } from "./screens/WorkspaceScreen";
import { AnsibleSetupDialog } from "./components/AnsibleSetupDialog";
import { UpdateDialog } from "./components/UpdateDialog";
import { UpdateProvider } from "./state/UpdateContext";
import { SettingsModal } from "./screens/SettingsModal";

function Router() {
  const [settingsOpen, setSettingsOpen] = useState(false);

  // The workspace stays mounted behind the settings modal so open VNC and
  // terminal sessions survive a trip to manage accounts.
  return (
    <>
      <WorkspaceScreen onOpenAccounts={() => setSettingsOpen(true)} />
      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
    </>
  );
}

function App() {
  return (
    <RentalProvider>
      <UpdateProvider>
        <Router />
        <UpdateDialog />
        <AnsibleSetupDialog />
      </UpdateProvider>
    </RentalProvider>
  );
}

export default App;
