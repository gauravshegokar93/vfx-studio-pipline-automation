const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/authMiddleware');
const controller = require('../controllers/artistMonitoringController');

const ALL_AUTHENTICATED_ROLES = [
  'Super Admin',
  'Admin',
  'Production Head',
  'Project Manager',
  'Department Supervisor',
  'Team Lead',
  'Lead',
  'Artist',
  'QC Artist'
];

const MONITORING_ROLES = [
  'Super Admin',
  'Admin',
  'Production Head',
  'Team Lead',
  'Lead'
];

// Session tracking endpoints (all authenticated users record heartbeats / tab closure)
router.post('/session/heartbeat', authMiddleware(ALL_AUTHENTICATED_ROLES, controller.heartbeat));
router.post('/session/tab-close', authMiddleware(ALL_AUTHENTICATED_ROLES, controller.tabClose));

// Monitoring & Analytics endpoints (Super Admin, Admin, Production Head, Team Lead)
router.get('/overview', authMiddleware(MONITORING_ROLES, controller.getOverview));
router.get('/artists/:artistId', authMiddleware(MONITORING_ROLES, controller.getArtistDetail));
router.get('/reports', authMiddleware(MONITORING_ROLES, controller.getReports));

module.exports = router;
