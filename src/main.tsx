import React from "react";
import ReactDOM from "react-dom/client";
import "./design-system/typography";
import "./styles.css";
import App from "./app/App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { TooltipProvider } from "./components/ui";
import { AppearanceProvider } from "./design-system/themes/themeEngine";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <AppearanceProvider>
        <TooltipProvider>
          <App />
        </TooltipProvider>
      </AppearanceProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
