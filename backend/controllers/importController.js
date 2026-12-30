const importService = require('../services/importService');

exports.uploadExcel = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'No file uploaded' });
        }
        const userId = req.user ? req.user.userId : 1;
        const projectId = req.body ? req.body.projectId : null;
        const result = await importService.processUpload(req.file, userId, projectId);
        res.json({ success: true, data: result });
    } catch (err) {
        console.error('[ImportController] uploadExcel Error:', err);
        res.status(500).json({ success: false, message: err.message || 'Internal Server Error' });
    }
};

exports.getBatches = async (req, res) => {
    try {
        const result = await importService.getBatches();
        res.json({ success: true, data: result });
    } catch (err) {
        console.error('[ImportController] getBatches Error:', err);
        res.status(500).json({ success: false, message: err.message || 'Internal Server Error' });
    }
};

exports.getBatchDetails = async (req, res) => {
    try {
        const { batchId } = req.params;
        const result = await importService.getBatchDetails(batchId);
        res.json({ success: true, data: result });
    } catch (err) {
        console.error('[ImportController] getBatchDetails Error:', err);
        res.status(500).json({ success: false, message: err.message || 'Internal Server Error' });
    }
};

exports.getBatchSummary = async (req, res) => {
    try {
        const { batchId } = req.params;
        const result = await importService.getBatchSummary(batchId);
        res.json({ success: true, data: result });
    } catch (err) {
        console.error('[ImportController] getBatchSummary Error:', err);
        res.status(500).json({ success: false, message: err.message || 'Internal Server Error' });
    }
};

exports.getBatchRows = async (req, res) => {
    try {
        const { batchId } = req.params;
        const result = await importService.getBatchRows(batchId);
        res.json({ success: true, data: result });
    } catch (err) {
        console.error('[ImportController] getBatchRows Error:', err);
        res.status(500).json({ success: false, message: err.message || 'Internal Server Error' });
    }
};

exports.updateRow = async (req, res) => {
    try {
        const { rowId } = req.params;
        const updates = req.body;
        const result = await importService.updateRow(rowId, updates);
        res.json({ success: true, data: result });
    } catch (err) {
        console.error('[ImportController] updateRow Error:', err);
        const statusCode = err.statusCode || (
            err.message && (
                err.message.includes('validation failed') ||
                err.message.includes('Cannot modify') ||
                err.message.includes('Cannot reduce') ||
                err.message.includes('conflict') ||
                err.message.includes('does not exist') ||
                err.message.includes('not exist') ||
                err.message.includes('not found') ||
                err.message.includes('Invalid') ||
                err.message.includes('Duplicate') ||
                err.message.includes('Ambiguous') ||
                err.message.includes('Integrity violation')
            ) ? 400 : 500
        );
        res.status(statusCode).json({
            success: false,
            message: err.message || (statusCode === 500 ? 'Internal Server Error' : 'Bad Request')
        });
    }
};

exports.revalidateBatch = async (req, res) => {
    try {
        const { batchId } = req.params;
        const result = await importService.revalidateBatch(batchId);
        res.json({ success: true, data: result });
    } catch (err) {
        console.error('[ImportController] revalidateBatch Error:', err);
        const statusCode = err.statusCode || 500;
        res.status(statusCode).json({ success: false, message: err.message || 'Internal Server Error' });
    }
};

exports.approveBatch = async (req, res) => {
    try {
        const { batchId } = req.params;
        const userId = req.user ? req.user.userId : 1;
        const result = await importService.approveBatch(batchId, userId);
        res.json({ success: true, data: result });
    } catch (err) {
        console.error('[ImportController] approveBatch Error:', err);
        const statusCode = err.statusCode || 400;
        res.status(statusCode).json({ success: false, message: err.message || 'Failed to approve import batch' });
    }
};

exports.createBatchTasks = async (req, res) => {
    try {
        const { batchId } = req.params;
        const userId = req.user ? req.user.userId : 1;
        const result = await importService.createBatchTasks(batchId, userId);
        res.json({ success: true, data: result });
    } catch (err) {
        console.error('[ImportController] createBatchTasks Error:', err);
        const statusCode = err.statusCode || 400;
        res.status(statusCode).json({ success: false, message: err.message || 'Failed to create tasks for import batch' });
    }
};

exports.getBatchCancellationPreview = async (req, res) => {
    try {
        const { batchId } = req.params;
        const result = await importService.getBatchCancellationPreview(batchId);
        res.json({ success: true, data: result });
    } catch (err) {
        console.error('[ImportController] getBatchCancellationPreview Error:', err);
        const statusCode = err.statusCode || 500;
        res.status(statusCode).json({ success: false, message: err.message || 'Failed to load cancellation preview' });
    }
};

exports.cancelBatch = async (req, res) => {
    try {
        const { batchId } = req.params;
        const userId = req.user ? req.user.userId : null;
        const { reason } = req.body || {};
        const result = await importService.cancelBatch(batchId, {
            userId,
            reason,
            ipAddress: req.ip || req.headers['x-forwarded-for'] || null,
            machineName: req.headers['x-machine-name'] || null
        });
        res.json(result);
    } catch (err) {
        console.error('[ImportController] cancelBatch Error:', err);
        const statusCode = err.statusCode || 400;
        res.status(statusCode).json({
            success: false,
            message: err.message || 'Failed to cancel import batch',
            ...(err.details ? { details: err.details } : {})
        });
    }
};



