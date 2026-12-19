import { useState } from "react";
import { RentalProvider } from "./state/RentalContext";
import { WorkspaceScreen } from "./screens/WorkspaceScreen";
import { SettingsModal } from "./screens/SettingsModal";
import "./App.css";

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
      <Router />
    </RentalProvider>
  );
}

export default App;
