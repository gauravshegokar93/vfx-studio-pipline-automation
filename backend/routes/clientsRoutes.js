const express = require('express');
const router = express.Router();
const {
  getClients,
  getClientById,
  postClient,
  putClient
} = require('../controllers/clientWorkflowController');

router.get('/', getClients);
router.get('/:id', getClientById);
router.post('/', postClient);
router.put('/:id', putClient);

module.exports = router;
