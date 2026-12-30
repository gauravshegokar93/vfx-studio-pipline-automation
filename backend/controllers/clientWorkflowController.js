const authMiddleware = require('../middleware/authMiddleware');
const clientWorkflowService = require('../services/clientWorkflowService');

function handleControllerError(res, error, fallbackMsg) {
  if (error?.statusCode) {
    return res.status(error.statusCode).json({
      success: false,
      error: error.code || 'REQUEST_ERROR',
      message: error.message
    });
  }
  console.error('[clientWorkflowController] Error:', error);
  return res.status(500).json({
    success: false,
    message: fallbackMsg,
    error: error.message
  });
}

// Strict Super Admin guard wrapping authMiddleware (rejects Admin, Production Head, Lead, Artist, QC Artist)
function strictSuperAdmin(handler) {
  return authMiddleware(['Super Admin'], async (req, res, next) => {
    try {
      const actorUserId = await clientWorkflowService.assertStrictSuperAdmin(req.user);
      req.superAdminUserId = actorUserId;
      return await handler(req, res, next);
    } catch (error) {
      return handleControllerError(res, error, 'Forbidden');
    }
  });
}

// Clients CRUD
async function getClients(req, res) {
  try {
    const { q, status } = req.query || {};
    const data = await clientWorkflowService.listClients({ q, status });
    return res.json(data);
  } catch (error) {
    return handleControllerError(res, error, 'Failed to fetch clients');
  }
}

async function getClientById(req, res) {
  try {
    const data = await clientWorkflowService.getClientDetails(req.params.id);
    return res.json(data);
  } catch (error) {
    return handleControllerError(res, error, 'Failed to fetch client details');
  }
}

async function postClient(req, res) {
  try {
    const data = await clientWorkflowService.createClient(req.body || {}, req.superAdminUserId);
    return res.status(201).json(data);
  } catch (error) {
    return handleControllerError(res, error, 'Failed to create client');
  }
}

async function putClient(req, res) {
  try {
    const data = await clientWorkflowService.updateClient(req.params.id, req.body || {}, req.superAdminUserId);
    return res.json(data);
  } catch (error) {
    return handleControllerError(res, error, 'Failed to update client');
  }
}

// Deliveries
async function getEligibleShots(req, res) {
  try {
    const { projectId, stageId, q } = req.query || {};
    const data = await clientWorkflowService.getEligibleShots({ projectId, stageId, q });
    return res.json(data);
  } catch (error) {
    return handleControllerError(res, error, 'Failed to load eligible shots');
  }
}

async function getClientDeliveries(req, res) {
  try {
    const { clientId, projectId, stageId, status, dateRange, startDate, endDate, q } = req.query || {};
    const data = await clientWorkflowService.listClientDeliveries({
      clientId,
      projectId,
      stageId,
      status,
      dateRange,
      startDate,
      endDate,
      q
    });
    return res.json(data);
  } catch (error) {
    return handleControllerError(res, error, 'Failed to fetch client deliveries');
  }
}

async function postClientDeliveries(req, res) {
  try {
    const data = await clientWorkflowService.createClientDeliveries(req.body || {}, req.superAdminUserId);
    return res.status(201).json(data);
  } catch (error) {
    return handleControllerError(res, error, 'Failed to submit client deliveries');
  }
}

async function getDeliveryHistory(req, res) {
  try {
    const data = await clientWorkflowService.getSubmissionHistory(req.params.id);
    return res.json(data);
  } catch (error) {
    return handleControllerError(res, error, 'Failed to fetch submission history');
  }
}

async function deleteDelivery(req, res) {
  try {
    const { reason } = req.body || {};
    const data = await clientWorkflowService.softDeleteSubmission(req.params.id, reason, req.superAdminUserId);
    return res.json(data);
  } catch (error) {
    return handleControllerError(res, error, 'Failed to soft-delete submission');
  }
}

// Client Reviews
async function getClientReviews(req, res) {
  try {
    const { clientId, projectId, stageId, status, dateRange, startDate, endDate, q } = req.query || {};
    const data = await clientWorkflowService.listClientReviews({
      clientId,
      projectId,
      stageId,
      status,
      dateRange,
      startDate,
      endDate,
      q
    });
    return res.json(data);
  } catch (error) {
    return handleControllerError(res, error, 'Failed to fetch client review queue');
  }
}

async function postClientDecision(req, res) {
  try {
    const data = await clientWorkflowService.recordClientDecision(
      req.params.submissionId,
      req.body || {},
      req.superAdminUserId
    );
    return res.json(data);
  } catch (error) {
    return handleControllerError(res, error, 'Failed to record client decision');
  }
}

async function patchClientReviewStatus(req, res) {
  try {
    const data = await clientWorkflowService.updateSubmissionStatus(
      req.params.submissionId,
      req.body || {},
      req.superAdminUserId
    );
    return res.json(data);
  } catch (error) {
    return handleControllerError(res, error, 'Failed to update client submission status');
  }
}

module.exports = {
  getClients: strictSuperAdmin(getClients),
  getClientById: strictSuperAdmin(getClientById),
  postClient: strictSuperAdmin(postClient),
  putClient: strictSuperAdmin(putClient),
  getEligibleShots: strictSuperAdmin(getEligibleShots),
  getClientDeliveries: strictSuperAdmin(getClientDeliveries),
  postClientDeliveries: strictSuperAdmin(postClientDeliveries),
  getDeliveryHistory: strictSuperAdmin(getDeliveryHistory),
  deleteDelivery: strictSuperAdmin(deleteDelivery),
  getClientReviews: strictSuperAdmin(getClientReviews),
  postClientDecision: strictSuperAdmin(postClientDecision),
  patchClientReviewStatus: strictSuperAdmin(patchClientReviewStatus)
};
