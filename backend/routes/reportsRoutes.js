const express = require('express');
const router = express.Router();
const { 
  getExecutiveDashboard, 
  getExecutiveDashboardArtistShots,
  getClientWorkflow,
  getDepartmentProgress, 
  getArtistWorkload, 
  getOverdueTasks,
  getAnalytics,
  getEmployeePerformance,
  getReviewPerformance
} = require('../controllers/reportsController');

router.get('/dashboard', getExecutiveDashboard);
router.get('/dashboard/artist-shots/:artistId', getExecutiveDashboardArtistShots);
router.get('/client-workflow', getClientWorkflow);
router.get('/department-progress', getDepartmentProgress);
router.get('/artist-workload', getArtistWorkload);
router.get('/overdue-tasks', getOverdueTasks);
router.get('/analytics', getAnalytics);
router.get('/employee-performance/:artistId', getEmployeePerformance);
router.get('/review-performance', getReviewPerformance);

module.exports = router;
