const express = require('express');
const router = express.Router();
const {
  getClientReviews,
  postClientDecision,
  patchClientReviewStatus
} = require('../controllers/clientWorkflowController');

router.get('/', getClientReviews);
router.post('/:submissionId/decision', postClientDecision);
router.patch('/:submissionId/status', patchClientReviewStatus);

module.exports = router;
