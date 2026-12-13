import React from "react";
import { createRoot } from "react-dom/client";
import TradingChart from "../src/client/TradingChart";
import EventOverlay from "../src/client/EventOverlay";

const rootElement = document.getElementById("jarvis-chart-root");
if (rootElement) {
  createRoot(rootElement).render(
    <React.StrictMode>
      <TradingChart />
      <EventOverlay />
    </React.StrictMode>
  );
}
