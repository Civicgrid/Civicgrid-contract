import express from "express";
import cors from "cors";
import { config } from "./config.js";
import { verifyRouter } from "./routes/verify.js";

const app = express();

// ─── Middleware ───────────────────────────────────────────────────────────────
app.use(
  cors({
    origin: process.env["FRONTEND_URL"] ?? "http://localhost:3000",
    methods: ["GET", "POST"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);
app.use(express.json({ limit: "32kb" }));

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use("/api/verify", verifyRouter);

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    network: config.network,
    civicId: config.civicIdAddress,
    gridTrade: config.gridTradeAddress,
    gridDao: config.gridDaoAddress,
  });
});

// 404 catch-all
app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// ─── Start ────────────────────────────────────────────────────────────────────
app.listen(config.port, () => {
  console.log(`✔ Civicgrid Oracle listening on http://localhost:${config.port}`);
  console.log(`  Network    : ${config.network}`);
  console.log(`  CivicID    : ${config.civicIdAddress}`);
  console.log(`  GridTrade  : ${config.gridTradeAddress}`);
  console.log(`  GridDAO    : ${config.gridDaoAddress}`);
});
