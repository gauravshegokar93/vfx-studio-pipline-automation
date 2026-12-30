const express = require('express');
const router = express.Router();
const {
  getEligibleShots,
  getClientDeliveries,
  postClientDeliveries,
  getDeliveryHistory,
  deleteDelivery
} = require('../controllers/clientWorkflowController');

router.get('/eligible-shots', getEligibleShots);
router.get('/', getClientDeliveries);
router.post('/', postClientDeliveries);
router.get('/:id/history', getDeliveryHistory);
router.delete('/:id', deleteDelivery);

module.exports = router;
