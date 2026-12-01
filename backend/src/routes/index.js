const express = require("express");
const aiRoutes = require("./aiRoutes");
const authRoutes = require("./authRoutes");
const conversationRoutes = require("./conversationRoutes");
const dashboardRoutes = require("./dashboardRoutes");
const integrationRoutes = require("./integrationRoutes");
const jobsRoutes = require("./jobsRoutes");
const ragRoutes = require("./ragRoutes");
const searchRoutes = require("./searchRoutes");

const router = express.Router();

router.use("/ai", aiRoutes);
router.use("/auth", authRoutes);
router.use("/conversations", conversationRoutes);
router.use("/dashboard", dashboardRoutes);
router.use("/integrations", integrationRoutes);
router.use("/jobs", jobsRoutes);
router.use("/rag", ragRoutes);
router.use("/search", searchRoutes);

module.exports = router;
