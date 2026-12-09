const { sql, config } = require('../config/db');
const monitoringService = require('../services/artistMonitoringService');

async function heartbeat(req, res) {
  try {
    const userId = parseInt(req.user?.userId, 10);
    if (isNaN(userId) || userId <= 0) {
      return res.status(401).json({ success: false, message: 'Unauthorized.' });
    }

    const { tabId, screen } = req.body || {};
    const result = await monitoringService.recordSessionHeartbeat({
      userId,
      tabId: tabId || 'default-tab',
      screen: screen || '/',
      ipAddress: req.ip || '',
      userAgent: req.headers['user-agent'] || ''
    });

    return res.status(200).json(result);
  } catch (err) {
    console.error('[artistMonitoringController.heartbeat] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to record session heartbeat', error: err.message });
  }
}

async function tabClose(req, res) {
  try {
    const userId = parseInt(req.user?.userId, 10);
    if (isNaN(userId) || userId <= 0) {
      return res.status(401).json({ success: false, message: 'Unauthorized.' });
    }

    const { tabId, isLastTab } = req.body || {};
    const result = await monitoringService.recordTabClose({
      userId,
      tabId: tabId || 'default-tab',
      isLastTab: Boolean(isLastTab)
    });

    return res.status(200).json(result);
  } catch (err) {
    console.error('[artistMonitoringController.tabClose] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to record tab close', error: err.message });
  }
}

async function getOverview(req, res) {
  try {
    const pool = await sql.connect(config);
    const requestedDeptId = req.query?.departmentId;
    const scope = await monitoringService.resolveMonitorScope(pool, req.user, requestedDeptId);

    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }

    const data = await monitoringService.getMonitoringOverview(scope, req.query || {});
    return res.status(200).json(data);
  } catch (err) {
    console.error('[artistMonitoringController.getOverview] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load artist monitoring overview', error: err.message });
  }
}

async function getArtistDetail(req, res) {
  try {
    const pool = await sql.connect(config);
    const scope = await monitoringService.resolveMonitorScope(pool, req.user, null);

    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }

    const data = await monitoringService.getArtistDetails(scope, req.params.artistId);
    if (data.error) {
      return res.status(data.status || 400).json({ success: false, error: data.error, message: data.message });
    }

    return res.status(200).json(data);
  } catch (err) {
    console.error('[artistMonitoringController.getArtistDetail] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load artist details', error: err.message });
  }
}

async function getReports(req, res) {
  try {
    const pool = await sql.connect(config);
    const requestedDeptId = req.query?.departmentId;
    const scope = await monitoringService.resolveMonitorScope(pool, req.user, requestedDeptId);

    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }

    const data = await monitoringService.getMorningEveningReport(scope, {
      type: req.query?.type,
      date: req.query?.date
    });
    return res.status(200).json(data);
  } catch (err) {
    console.error('[artistMonitoringController.getReports] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to generate monitoring report', error: err.message });
  }
}

module.exports = {
  heartbeat,
  tabClose,
  getOverview,
  getArtistDetail,
  getReports
};
