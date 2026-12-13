const express = require("express");
const path = require("path");
const { evaluate } = require("./src/intelligence/engine");

const app = express();
const PORT = process.env.PORT || 3000;

app.disable("x-powered-by");
app.use(express.json({ limit: "256kb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/health", (req, res) => {
  res.json({ status: "online", service: "JARVIS Enterprises", intelligence: "paper-only" });
});

// Analysis endpoint only: this does not create, route, or execute orders.
app.post("/api/intelligence/evaluate", (req, res) => {
  try {
    const result = evaluate(req.body);
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: "INVALID_ANALYSIS_INPUT", message: error.message });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`JARVIS Enterprises running on port ${PORT}`);
});
