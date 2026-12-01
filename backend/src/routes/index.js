const express = require("express");
const aiRoutes = require("./aiRoutes");
const authRoutes = require("./authRoutes");
const conversationRoutes = require("./conversationRoutes");
const dashboardRoutes = require("./dashboardRoutes");
const integrationRoutes = require("./integrationRoutes");
const jobsRoutes = require("./jobsRoutes");
const memoryRoutes = require("./memoryRoutes");
const ragRoutes = require("./ragRoutes");
const researchRoutes = require("./researchRoutes");
const searchRoutes = require("./searchRoutes");

const router = express.Router();

router.use("/ai", aiRoutes);
router.use("/auth", authRoutes);
router.use("/conversations", conversationRoutes);
router.use("/dashboard", dashboardRoutes);
router.use("/integrations", integrationRoutes);
router.use("/jobs", jobsRoutes);
router.use("/memories", memoryRoutes);
router.use("/rag", ragRoutes);
router.use("/research", researchRoutes);
router.use("/search", searchRoutes);

module.exports = router;
