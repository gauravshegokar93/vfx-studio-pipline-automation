const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/authMiddleware');
const workStatusService = require('../services/workStatusService');

async function handleGetMyStatus(req, res) {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const result = await workStatusService.getMyWorkStatus(req.user?.userId);
    if (!result.ok) {
      return res.status(result.httpCode || 400).json({
        success: false,
        error: result.error,
        message: result.message
      });
    }
    return res.json({ success: true, ...result });
  } catch (err) {
    console.error('[workStatusRoutes.getMe] Error:', err);
    return res.status(500).json({
      success: false,
      error: 'SERVER_ERROR',
      message: 'Failed to fetch current work status',
      errorDetail: err.message
    });
  }
}

function makeStartHandler(statusType) {
  return async (req, res) => {
    try {
      const { notes } = req.body || {};
      const result = await workStatusService.startWorkStatus(req.user?.userId, statusType, notes);
      if (!result.ok) {
        return res.status(result.httpCode || 400).json({
          success: false,
          error: result.error,
          message: result.message,
          activeSession: result.activeSession || null
        });
      }
      return res.json({ success: true, ...result });
    } catch (err) {
      console.error(`[workStatusRoutes.start.${statusType}] Error:`, err);
      return res.status(500).json({
        success: false,
        error: 'SERVER_ERROR',
        message: `Failed to start ${statusType.toLowerCase()} session`,
        errorDetail: err.message
      });
    }
  };
}

async function handleResumeWork(req, res) {
  try {
    const result = await workStatusService.resumeWorkStatus(req.user?.userId);
    if (!result.ok) {
      return res.status(result.httpCode || 400).json({
        success: false,
        error: result.error,
        message: result.message
      });
    }
    return res.json({ success: true, ...result });
  } catch (err) {
    console.error('[workStatusRoutes.resume] Error:', err);
    return res.status(500).json({
      success: false,
      error: 'SERVER_ERROR',
      message: 'Failed to resume work status',
      errorDetail: err.message
    });
  }
}

router.get('/me', authMiddleware([], handleGetMyStatus));
router.post('/break/start', authMiddleware([], makeStartHandler('BREAK')));
router.post('/idle/start', authMiddleware([], makeStartHandler('IDLE')));
router.post('/resume', authMiddleware([], handleResumeWork));

module.exports = router;
