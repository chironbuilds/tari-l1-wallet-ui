import { ToastProvider } from "./components/toast";
import { LanguageProvider } from "./i18n";
import { StoreProvider, useStore } from "./store";
import { Dashboard } from "./components/Dashboard";
import { Welcome } from "./components/Welcome";
import { LockScreen } from "./components/LockScreen";
import { VaultPanel } from "./components/vault/VaultPanel";
import { parseLink } from "./lib/vault/links";

function Gate() {
  const { ready, wallet, walletLocked } = useStore();
  if (!ready) return null;
  if (walletLocked) return <LockScreen />;
  if (wallet) return <Dashboard />;
  // A member link works without a wallet: members sign with their own vault key, not wallet funds.
  const link = parseLink(window.location.hash);
  if (link && link.t !== "receipt") {
    return (
      <div className="mx-auto max-w-2xl p-5">
        <VaultPanel initialLink={link} />
      </div>
    );
  }
  return <Welcome />;
}

export function App() {
  return (
    <LanguageProvider>
      <ToastProvider>
        <StoreProvider>
          <Gate />
        </StoreProvider>
      </ToastProvider>
    </LanguageProvider>
  );
}

export default App;
