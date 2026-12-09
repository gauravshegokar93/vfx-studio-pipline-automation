const express = require('express');
const router = express.Router();
const leaveController = require('../controllers/leaveController');
const authMiddleware = require('../middleware/authMiddleware');

// All authenticated studio users may access /api/leaves endpoints;
// leaveController enforces strict role, owner, and department-level RBAC per action.
router.use(authMiddleware([], (req, res, next) => next()));

router.get('/filters', leaveController.getLeaveFilterOptions);
router.get('/', leaveController.getLeaves);
router.get('/:id', leaveController.getLeaveById);
router.post('/', leaveController.submitLeave);
router.put('/:id/status', leaveController.updateLeaveStatus);
router.post('/:id/cancel', leaveController.cancelLeave);

module.exports = router;
