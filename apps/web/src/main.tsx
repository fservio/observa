import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./design-system/tokens.css";
import "./design-system/legacy-bridge.css";
import "./design-system/components.css";
import { branding } from "./branding";
document.documentElement.dataset.observaDesign = "v1";
document.title = `${branding.name} | ${branding.subtitle}`;
document.documentElement.style.setProperty("--blue-900", branding.colors.primary);
document.documentElement.style.setProperty("--blue-800", branding.colors.secondary);
document.documentElement.style.setProperty("--aqua-600", branding.colors.accent);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
