import React from "react";
import { createRoot } from "react-dom/client";
import TradingChart from "../src/client/TradingChart";

const rootElement = document.getElementById("jarvis-chart-root");
if (rootElement) {
  createRoot(rootElement).render(
    <React.StrictMode>
      <TradingChart />
    </React.StrictMode>
  );
}
