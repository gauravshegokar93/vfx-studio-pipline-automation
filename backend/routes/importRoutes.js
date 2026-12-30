const express = require('express');
const router = express.Router();
const multer = require('multer');
const authMiddleware = require('../middleware/authMiddleware');
const importController = require('../controllers/importController');

// Configure multer for Excel uploads
const storage = multer.memoryStorage();
const upload = multer({
    storage,
    fileFilter: (req, file, cb) => {
        if (
            file.mimetype === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
            file.mimetype === 'application/vnd.ms-excel'
        ) {
            cb(null, true);
        } else {
            cb(new Error('Invalid file type. Only Excel files are allowed.'));
        }
    }
});

// Explicit roles authorized to edit Bid Sheet rows
const BID_SHEET_EDIT_ROLES = [
    'Super Admin',
    'Admin',
    'Production Head',
    'Project Manager',
    'Team Lead',
    'Lead'
];

// Strict authorization for cancelling imports: Super Admin, Admin, or explicit 'import.cancel' permission
const CANCEL_IMPORT_ROLES = [
    'Super Admin',
    'Admin',
    'import.cancel'
];

// Import endpoints
router.post('/upload', authMiddleware(), upload.single('file'), importController.uploadExcel);
router.get('/batches', authMiddleware(), importController.getBatches);
router.get('/batches/:batchId', authMiddleware(), importController.getBatchDetails);
router.get('/batches/:batchId/summary', authMiddleware(), importController.getBatchSummary);
router.get('/batches/:batchId/rows', authMiddleware(), importController.getBatchRows);
router.get('/batches/:batchId/cancellation-preview', authMiddleware(CANCEL_IMPORT_ROLES), importController.getBatchCancellationPreview);

router.put('/rows/:rowId', authMiddleware(BID_SHEET_EDIT_ROLES), importController.updateRow);
router.post('/batches/:batchId/revalidate', authMiddleware(), importController.revalidateBatch);
router.post('/batches/:batchId/approve', authMiddleware(), importController.approveBatch);
router.post('/batches/:batchId/create-tasks', authMiddleware(), importController.createBatchTasks);
router.post('/batches/:batchId/cancel', authMiddleware(CANCEL_IMPORT_ROLES), importController.cancelBatch);

console.log("Registering Import Routes...");
module.exports = router;

