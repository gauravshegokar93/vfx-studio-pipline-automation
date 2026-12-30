const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const router = express.Router();
const leaveController = require('../controllers/leaveController');
const authMiddleware = require('../middleware/authMiddleware');

const UPLOAD_DIR = path.join(__dirname, '..', 'uploads', 'leaves');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.doc', '.docx', '.txt']);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    cb(null, UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeBase = path.basename(file.originalname || 'attachment', ext).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
    cb(null, `${Date.now()}_${safeBase}${ext}`);
  },
});

const uploadMiddleware = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return cb(new Error('Unsupported attachment type. Allowed: PDF, PNG, JPG, WEBP, DOC, DOCX, TXT.'));
    }
    return cb(null, true);
  },
});

function optionalLeaveAttachment(req, res, next) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (!ct.includes('multipart/form-data')) {
    return next();
  }
  uploadMiddleware.single('attachment')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ success: false, message: err.message || 'Invalid leave attachment' });
    }
    return next();
  });
}

// All authenticated studio users may access /api/leaves endpoints;
// leaveController enforces strict role, owner, department, and HR RBAC per action.
router.use(authMiddleware([], (req, res, next) => next()));

router.get('/filters', leaveController.getLeaveFilterOptions);
router.get('/dashboard', leaveController.getLeaveDashboard);
router.get('/calendar', leaveController.getLeaveCalendar);
router.get('/export', leaveController.exportLeaves);

router.get('/holidays', leaveController.getStudioHolidays);
router.post('/holidays', leaveController.createStudioHoliday);
router.put('/holidays/:holidayId', leaveController.updateStudioHoliday);
router.post('/holidays/:holidayId/cancel', leaveController.cancelStudioHoliday);
router.get('/holidays/:holidayId/audit', leaveController.getHolidayAudit);

router.get('/weekly-off-policy', leaveController.getWeeklyOffPolicy);
router.put('/weekly-off-policy', leaveController.updateWeeklyOffPolicy);

router.get('/conflicts', leaveController.getAttendanceConflicts);
router.put('/conflicts/:conflictId/resolve', leaveController.resolveAttendanceConflict);

router.get('/', leaveController.getLeaves);
router.get('/:id/attachment', leaveController.downloadLeaveAttachment);
router.get('/:id', leaveController.getLeaveById);
router.post('/', optionalLeaveAttachment, leaveController.submitLeave);
router.put('/:id/status', leaveController.updateLeaveStatus);
router.post('/:id/cancel', leaveController.cancelLeave);

module.exports = router;
