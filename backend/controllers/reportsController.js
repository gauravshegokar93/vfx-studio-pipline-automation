const authMiddleware = require('../middleware/authMiddleware');
const { 
  getDashboardData, 
  getDashboardArtistShots,
  getClientWorkflowReport,
  getDepartmentProgressReport, 
  getArtistWorkloadReport, 
  getOverdueTasksReport,
  getAnalyticsReport,
  getEmployeePerformanceReport
} = require('../services/reportsService');
const { getReviewPerformanceAnalytics } = require('../services/reviewAnalyticsService');

const secured = (handler) => authMiddleware(['dashboard.view', 'reports.view', 'workspace.production_head', 'workspace.team_lead', 'Production Head', 'Department Supervisor', 'Team Lead', 'Lead', 'Artist', 'Super Admin', 'Admin'], handler);

async function getExecutiveDashboard(req, res) {
  try {
    const { projectId, departmentId, stageId, dateRange, startDate, endDate } = req.query || {};
    const data = await getDashboardData({ projectId, departmentId, stageId, dateRange, startDate, endDate });
    return res.json(data);
  } catch (error) {
    console.error('[getExecutiveDashboard] Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch executive dashboard overview data',
      error: error.message
    });
  }
}

async function getExecutiveDashboardArtistShots(req, res) {
  try {
    const { artistId } = req.params;
    const { projectId, departmentId, stageId, dateRange, startDate, endDate } = req.query || {};
    const data = await getDashboardArtistShots(artistId, { projectId, departmentId, stageId, dateRange, startDate, endDate });
    return res.json(data);
  } catch (error) {
    if (error?.statusCode === 400 || error?.statusCode === 404) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error('[getExecutiveDashboardArtistShots] Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch artist shot drilldown data',
      error: error.message
    });
  }
}

async function getDepartmentProgress(req, res) {
  try {
    const { projectId, dateRange, startDate, endDate, stageId, departmentId, stage, department } = req.query || {};
    const data = await getDepartmentProgressReport({
      projectId,
      dateRange,
      startDate,
      endDate,
      stageId,
      departmentId,
      stage,
      department,
      reqUser: req.user
    });
    return res.json(data);
  } catch (error) {
    if (error?.statusCode === 400 || error?.statusCode === 401 || error?.statusCode === 403) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message
      });
    }
    console.error('[getDepartmentProgress] Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch department progress report',
      error: error.message
    });
  }
}

async function getArtistWorkload(req, res) {
  try {
    const { departmentId, searchQuery } = req.query || {};
    const data = await getArtistWorkloadReport({ departmentId, searchQuery });
    return res.json(data);
  } catch (error) {
    console.error('[getArtistWorkload] Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch artist workload report',
      error: error.message
    });
  }
}

async function getOverdueTasks(req, res) {
  try {
    const { projectId, stageId } = req.query || {};
    const data = await getOverdueTasksReport({ projectId, stageId });
    return res.json(data);
  } catch (error) {
    console.error('[getOverdueTasks] Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch overdue tasks report',
      error: error.message
    });
  }
}

async function getAnalytics(req, res) {
  try {
    const { projectId, stageId, artistId, dateRange, startDate, endDate, complexity } = req.query || {};

    if (stageId && stageId !== 'all' && isNaN(parseInt(stageId, 10))) {
      return res.status(400).json({ success: false, message: 'Invalid stageId parameter. Must be an integer or "all".' });
    }
    if (artistId && artistId !== 'all' && isNaN(parseInt(artistId, 10))) {
      return res.status(400).json({ success: false, message: 'Invalid artistId parameter. Must be an integer or "all".' });
    }

    const data = await getAnalyticsReport({ projectId, stageId, artistId, dateRange, startDate, endDate, complexity });
    return res.json(data);
  } catch (error) {
    console.error('[getAnalytics] Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch studio analytics data',
      error: error.message
    });
  }
}

async function getEmployeePerformance(req, res) {
  try {
    const { artistId } = req.params;
    
    if (!artistId || isNaN(parseInt(artistId, 10))) {
      return res.status(400).json({ success: false, message: 'Invalid artistId parameter.' });
    }

    const data = await getEmployeePerformanceReport(parseInt(artistId, 10));
    return res.json({ success: true, data });
  } catch (error) {
    console.error('[getEmployeePerformance] Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch employee performance data',
      error: error.message
    });
  }
}

async function getClientWorkflow(req, res) {
  try {
    const { projectId, stageId, departmentId, clientId, dateRange, startDate, endDate } = req.query || {};
    const data = await getClientWorkflowReport({
      projectId,
      stageId: stageId || departmentId,
      clientId,
      dateRange,
      startDate,
      endDate
    });
    return res.json(data);
  } catch (error) {
    console.error('[getClientWorkflow] Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch client workflow summary report',
      error: error.message
    });
  }
}

async function getReviewPerformance(req, res) {
  try {
    const { projectId, stageId, artistId, leadId, supervisorId, dateRange, startDate, endDate } = req.query || {};
    const data = await getReviewPerformanceAnalytics({
      projectId,
      stageId,
      artistId,
      leadId,
      supervisorId,
      dateRange,
      startDate,
      endDate
    });
    return res.json(data);
  } catch (error) {
    console.error('[getReviewPerformance] Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch review and KB performance analytics',
      error: error.message
    });
  }
}

module.exports = {
  getExecutiveDashboard: secured(getExecutiveDashboard),
  getExecutiveDashboardArtistShots: secured(getExecutiveDashboardArtistShots),
  getClientWorkflow: authMiddleware(['Super Admin', 'Production Head', 'Admin', 'dashboard.view'], getClientWorkflow),
  getDepartmentProgress: secured(getDepartmentProgress),
  getArtistWorkload: secured(getArtistWorkload),
  getOverdueTasks: secured(getOverdueTasks),
  getAnalytics: secured(getAnalytics),
  getEmployeePerformance: secured(getEmployeePerformance),
  getReviewPerformance: authMiddleware(
    ['reports.view', 'dashboard.view', 'workspace.production_head', 'workspace.team_lead', 'Production Head', 'Department Supervisor', 'Project Manager', 'Team Lead', 'Lead', 'QC Artist', 'Super Admin', 'Admin'],
    getReviewPerformance
  )
};

