
const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

// Serve website static files
app.use(express.static(path.join(__dirname, "public")));

// Main website route
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Health check
app.get("/health", (req, res) => {
  res.json({
    status: "online",
    service: "JARVIS Enterprises"
  });
});

// Start server
app.listen(PORT, "0.0.0.0", () => {
  console.log(`JARVIS Enterprises running on port ${PORT}`);
});
