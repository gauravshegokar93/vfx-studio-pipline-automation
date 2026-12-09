const express = require('express');
const router = express.Router();
const {
  getResourceReportFilters,
  getResourceUtilization,
  getArtistEfficiency,
  getShotUtilization,
  getDateUtilization,
  getShowUtilization,
  getBatchUtilization,
  exportResourceReport,
  printResourceReport
} = require('../controllers/resourceReportsController');

router.get('/filters', getResourceReportFilters);
router.get('/export', exportResourceReport);
router.get('/resource-utilization', getResourceUtilization);
router.get('/artist-efficiency', getArtistEfficiency);
router.get('/shot-utilization', getShotUtilization);
router.get('/date-utilization', getDateUtilization);
router.get('/show-utilization', getShowUtilization);
router.get('/batch-utilization', getBatchUtilization);
router.get('/:reportType/export', exportResourceReport);
router.get('/:reportType/print', printResourceReport);

module.exports = router;
