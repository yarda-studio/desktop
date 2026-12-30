import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import ErrorBoundary from "./components/ErrorBoundary";
import { blockBrowserShortcuts } from "./lib/browserKeys";
import { captureErrors } from "./lib/errorReports";
import { IS_MAC } from "./lib/platform";
import "./styles/globals.css";
import "./styles/accents.css";

captureErrors();
// Reloading stays available while developing.
if (!IS_MAC && import.meta.env.PROD) blockBrowserShortcuts();

const App = lazy(() => import("./App"));
const PresentationView = lazy(() => import("./views/PresentationView"));
const StageView = lazy(() => import("./features/stage/StageView"));

const flags = window as { __SCRIPTURA_PRESENTATION__?: boolean; __SCRIPTURA_STAGE__?: boolean };
const isPresentation = flags.__SCRIPTURA_PRESENTATION__ === true;
const isStage = flags.__SCRIPTURA_STAGE__ === true;
const isAlpha = isPresentation && new URLSearchParams(window.location.search).get("alpha") === "1";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <Suspense fallback={isPresentation || isStage ? <div style={{ position: "fixed", inset: 0, background: isAlpha ? "transparent" : "#000" }} /> : null}>
        {isStage ? <StageView /> : isPresentation ? <PresentationView /> : <App />}
      </Suspense>
    </ErrorBoundary>
  </React.StrictMode>
);
