import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";

async function main() {
  // Only in development outside Tauri (a regular browser), return mock data in place of the Rust side.
  if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
    const { installTauriMock } = await import("./dev/mockTauri");
    installTauriMock();
  }

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void main();
