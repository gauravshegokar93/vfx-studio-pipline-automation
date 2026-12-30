const { sql, config } = require('../config/db');
const xlsx = require('xlsx');

const TASK_CODE_MAX_LEN = 30;
const TASK_NAME_MAX_LEN = 200;
const TASK_DESCRIPTION_MAX_LEN = 1000;

/**
 * Derive schema-safe TaskMaster column values from row data without mutating
 * source ImportBatchRow strings.
 */
function buildTaskFieldValues(shotCode, deptName, rawDescription) {
    let taskCode = `${shotCode}_${deptName}`;
    if (taskCode.length > TASK_CODE_MAX_LEN) {
        const suffix = `_${deptName}`;
        taskCode = `${shotCode.substring(0, TASK_CODE_MAX_LEN - suffix.length)}${suffix}`;
    }
    const taskName = `${shotCode} - ${deptName}`.slice(0, TASK_NAME_MAX_LEN);
    const trimmedDesc = rawDescription ? String(rawDescription).trim() : '';
    const description = trimmedDesc ? trimmedDesc.slice(0, TASK_DESCRIPTION_MAX_LEN) : null;
    return { taskCode, taskName, description };
}

/**
 * Resolve a guaranteed-unique TaskCode (<= 30 chars) within TaskMaster's unique index,
 * preserving the standard `${shotCode}_${deptName}` format when no collision exists and
 * disambiguating deterministically using ShotId when long ShotCodes collide after truncation.
 */
async function resolveUniqueTaskCode(transaction, shotId, shotCode, deptName, excludeTaskId = null) {
    const isTaskCodeAvailable = async (candidate) => {
        const req = new sql.Request(transaction);
        req.input('TaskCode', sql.VarChar(TASK_CODE_MAX_LEN), candidate);
        req.input('ExcludeTaskID', sql.BigInt, excludeTaskId);
        const res = await req.query(`
            SELECT TOP 1 TaskID
            FROM TaskMaster WITH (UPDLOCK, HOLDLOCK)
            WHERE TaskCode = @TaskCode
              AND (@ExcludeTaskID IS NULL OR TaskID != @ExcludeTaskID)
        `);
        return !res.recordset || res.recordset.length === 0;
    };

    const { taskCode: baseCandidate } = buildTaskFieldValues(shotCode, deptName, '');
    if (await isTaskCodeAvailable(baseCandidate)) {
        return baseCandidate;
    }

    const disambigSuffix = `_${shotId}_${deptName}`;
    const maxPrefixLen = Math.max(1, TASK_CODE_MAX_LEN - disambigSuffix.length);
    const primaryCandidate = `${shotCode.substring(0, maxPrefixLen)}${disambigSuffix}`.slice(0, TASK_CODE_MAX_LEN);
    if (await isTaskCodeAvailable(primaryCandidate)) {
        return primaryCandidate;
    }

    for (let attempt = 2; attempt <= 999; attempt++) {
        const numberedSuffix = `_${shotId}_${attempt}_${deptName}`;
        const prefixLen = Math.max(1, TASK_CODE_MAX_LEN - numberedSuffix.length);
        const candidate = `${shotCode.substring(0, prefixLen)}${numberedSuffix}`.slice(0, TASK_CODE_MAX_LEN);
        if (await isTaskCodeAvailable(candidate)) {
            return candidate;
        }
    }

    throw new Error(
        `Unable to generate a unique TaskCode (max ${TASK_CODE_MAX_LEN} chars) for ShotID ${shotId} ("${shotCode}", ${deptName}).`
    );
}

function formatShotConflictDetails(records) {
    return (records || [])
        .map(m => `ShotId=${m.ShotId} (ProjectId=${m.ProjectId}, SequenceId=${m.SequenceId}, Reel="${m.ReelName || ''}", Sequence="${m.SequenceCode || ''}", ShotCode="${m.ShotCode}")`)
        .join('; ');
}

/**
 * Look up ShotMaster strictly by the business key (ProjectId, Reel/Sequence, ShotCode).
 * Falls back to default 'R01' / project-wide only when Episode is blank on legacy rows.
 */
async function findShotsByBusinessKey(transaction, projectId, episodeName, shotCode) {
    if (!shotCode) return [];
    const trimmedEp = episodeName ? String(episodeName).trim() : '';

    if (trimmedEp) {
        const req = new sql.Request(transaction);
        req.input('ProjectId', sql.BigInt, projectId);
        req.input('ShotCode', sql.NVarChar(255), shotCode);
        req.input('Episode', sql.NVarChar(100), trimmedEp);
        const res = await req.query(`
            SELECT s.ShotId, s.SequenceId, s.ShotCode, s.FrameStart, s.FrameEnd, s.Duration,
                   seq.SequenceCode, seq.SequenceName, r.ReelId, r.ReelName, pm.ProjectId, pm.ProjectCode
            FROM ShotMaster s WITH (UPDLOCK, HOLDLOCK)
            INNER JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
            INNER JOIN ReelMaster r ON seq.ReelId = r.ReelId
            INNER JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
            WHERE pm.ProjectId = @ProjectId
              AND s.ShotCode = @ShotCode
              AND (r.ReelName = @Episode OR seq.SequenceCode = @Episode OR seq.SequenceName = @Episode)
            ORDER BY s.ShotId ASC
        `);
        return res.recordset || [];
    }

    const r01Req = new sql.Request(transaction);
    r01Req.input('ProjectId', sql.BigInt, projectId);
    r01Req.input('ShotCode', sql.NVarChar(255), shotCode);
    const r01Res = await r01Req.query(`
        SELECT s.ShotId, s.SequenceId, s.ShotCode, s.FrameStart, s.FrameEnd, s.Duration,
               seq.SequenceCode, seq.SequenceName, r.ReelId, r.ReelName, pm.ProjectId, pm.ProjectCode
        FROM ShotMaster s WITH (UPDLOCK, HOLDLOCK)
        INNER JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
        INNER JOIN ReelMaster r ON seq.ReelId = r.ReelId
        INNER JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        WHERE pm.ProjectId = @ProjectId
          AND s.ShotCode = @ShotCode
          AND (r.ReelName = 'R01' OR seq.SequenceCode = 'R01')
        ORDER BY s.ShotId ASC
    `);
    if (r01Res.recordset && r01Res.recordset.length > 0) {
        return r01Res.recordset;
    }

    const fallbackReq = new sql.Request(transaction);
    fallbackReq.input('ProjectId', sql.BigInt, projectId);
    fallbackReq.input('ShotCode', sql.NVarChar(255), shotCode);
    const fallbackRes = await fallbackReq.query(`
        SELECT s.ShotId, s.SequenceId, s.ShotCode, s.FrameStart, s.FrameEnd, s.Duration,
               seq.SequenceCode, seq.SequenceName, r.ReelId, r.ReelName, pm.ProjectId, pm.ProjectCode
        FROM ShotMaster s WITH (UPDLOCK, HOLDLOCK)
        INNER JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
        INNER JOIN ReelMaster r ON seq.ReelId = r.ReelId
        INNER JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        WHERE pm.ProjectId = @ProjectId
          AND s.ShotCode = @ShotCode
        ORDER BY s.ShotId ASC
    `);
    return fallbackRes.recordset || [];
}

function createImportError(statusCode, message, details = null) {
    const err = new Error(message);
    err.statusCode = statusCode;
    if (details) err.details = details;
    return err;
}

async function acquireBatchAppLock(transaction, batchId) {
    const lockReq = new sql.Request(transaction);
    lockReq.input('Resource', sql.NVarChar(255), `ImportBatch:${batchId}`);
    await lockReq.query(`
        DECLARE @lockResult INT;
        EXEC @lockResult = sp_getapplock
            @Resource = @Resource,
            @LockMode = 'Exclusive',
            @LockOwner = 'Transaction',
            @LockTimeout = 10000;
        IF @lockResult < 0
            THROW 51000, 'Another operation is currently modifying this import batch. Please retry.', 1;
    `);
}

function getBatchRowDeptSlots(row) {
    const slots = [];
    if ((Number(row.RotoBid) || 0) > 0) slots.push({ stageName: 'Roto', bid: Number(row.RotoBid) || 0 });
    if ((Number(row.PaintBid) || 0) > 0) slots.push({ stageName: 'Paint', bid: Number(row.PaintBid) || 0 });
    if ((Number(row.CompBid) || 0) > 0) slots.push({ stageName: 'Comp', bid: Number(row.CompBid) || 0 });
    if ((Number(row.CGBid) || 0) > 0) slots.push({ stageName: 'CG', bid: Number(row.CGBid) || 0 });
    return slots;
}

function evaluateRowSetValidation(rows) {
    const shotSet = new Set();
    let validRows = 0;
    let invalidRows = 0;
    let expectedTaskCount = 0;

    for (const row of rows || []) {
        const clone = { ...row };
        const validation = runValidations(clone);
        const duplicateKey = `${row.Project || ''}_${row.Episode || ''}_${row.ShotName || ''}`;
        let isValid = validation.status === 'VALID' && row.ValidationStatus === 'VALID';
        if (duplicateKey !== '__') {
            if (shotSet.has(duplicateKey)) {
                isValid = false;
            } else {
                shotSet.add(duplicateKey);
            }
        }
        if (isValid) {
            validRows++;
            expectedTaskCount += getBatchRowDeptSlots(row).length;
        } else {
            invalidRows++;
        }
    }

    return {
        totalRows: (rows || []).length,
        validRows,
        invalidRows,
        expectedTaskCount
    };
}

/**
 * Safely roll back an active/aborted SQL transaction without masking the root
 * cause error when SQL Server already aborted the transaction.
 */
async function safeRollbackAndRethrow(transaction, err, contextLabel) {
    if (transaction) {
        try {
            await transaction.rollback();
        } catch (rollbackErr) {
            console.error(`[${contextLabel}] Rollback warning:`, rollbackErr.message);
        }
    }
    throw (err && err.code === 'EABORT' && err.originalError) ? err.originalError : err;
}

function normalizeHeader(key) {
    if (!key) return '';
    const clean = key.toString().trim().replace(/\*$/, '').trim().toLowerCase();

    switch (clean) {
        case 'project':
            return 'Project';
        case 'reel':
        case 'ep/reel':
        case 'episode/reel':
        case 'episode':
        case 'reel no':
            return 'Episode';
        case 'shot':
        case 'shot name':
        case 'client shot name':
        case 'shot no.':
            return 'ShotName';
        case 'batch':
            return 'Batch';
        case 'department':
            return 'Department';
        case 'head in':
        case 'headin':
            return 'HeadIn';
        case 'tail out':
        case 'tailout':
            return 'TailOut';
        case 'frame range':
        case 'framerange':
        case 'frame count':
            return 'FrameRange';
        case 'sow':
        case 'scope of work':
        case 'vfx work description':
            return 'SOW';
        case 'notes':
        case 'cut summary':
            return 'Notes';
        case 'vendor':
            return 'Vendor';
        case 'complexity':
        case 'shot complexity':
        case 'complexity level':
            return 'Complexity';
        case 'roto':
        case 'roto bid':
            return 'RotoBid';
        case 'paint':
        case 'paint bid':
            return 'PaintBid';
        case 'comp':
        case 'comp bid':
            return 'CompBid';
        case 'cg':
        case 'cg bid':
            return 'CGBid';
        case 'total':
        case 'total bid':
            return 'TotalBid';
        case 'eta':
            return 'ETA';
        case 'status':
            return 'Status';
        case 'thumbnail':
            return 'ThumbnailPath';
        default:
            return key.trim();
    }
}

function isValidCalendarDate(y, m, d) {
    if (typeof y !== 'number' || typeof m !== 'number' || typeof d !== 'number') return false;
    if (isNaN(y) || isNaN(m) || isNaN(d)) return false;
    if (y < 1900 || y > 2100) return false;
    if (m < 1 || m > 12) return false;
    if (d < 1 || d > 31) return false;

    // Use Date.UTC to verify that year, month, and day did not roll over
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && (dt.getUTCMonth() + 1) === m && dt.getUTCDate() === d;
}

function parseDate(value) {
    if (value === undefined || value === null || value === '') return null;
    if (value instanceof Date) {
        if (isNaN(value.getTime())) return null;
        const y = value.getUTCFullYear();
        const m = value.getUTCMonth() + 1;
        const d = value.getUTCDate();
        if (!isValidCalendarDate(y, m, d)) return null;
        return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    if (typeof value === 'number') {
        try {
            const parsed = xlsx.SSF.parse_date_code(value);
            if (parsed && parsed.y && parsed.m && parsed.d) {
                if (!isValidCalendarDate(parsed.y, parsed.m, parsed.d)) return null;
                return `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
            }
        } catch {
            return null;
        }
    }
    if (typeof value === 'string') {
        const clean = value.trim();
        if (!clean || /^(tbd|n\/?a|none|null|-)$/i.test(clean)) return null;

        // YYYY-MM-DD or YYYY/MM/DD
        const ymd = clean.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
        if (ymd) {
            const y = parseInt(ymd[1], 10);
            const m = parseInt(ymd[2], 10);
            const d = parseInt(ymd[3], 10);
            if (!isValidCalendarDate(y, m, d)) return null;
            return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }

        // DD/MM/YYYY or DD-MM-YYYY
        const dmy = clean.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
        if (dmy) {
            const d = parseInt(dmy[1], 10);
            const m = parseInt(dmy[2], 10);
            const y = parseInt(dmy[3], 10);
            if (!isValidCalendarDate(y, m, d)) return null;
            return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }

        // ISO format (YYYY-MM-DDTHH:mm:ss...)
        if (clean.includes('T')) {
            const dObj = new Date(clean);
            if (!isNaN(dObj.getTime())) {
                const y = dObj.getUTCFullYear();
                const m = dObj.getUTCMonth() + 1;
                const d = dObj.getUTCDate();
                if (isValidCalendarDate(y, m, d)) {
                    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
                }
            }
        }
    }
    return null;
}

function toSafeString(val, maxLength) {
    if (val === undefined || val === null) return null;
    const s = String(val).trim();
    if (s === '') return null;
    return maxLength ? s.substring(0, maxLength) : s;
}

function toSafeInt(val, rowNumber = null, columnName = null) {
    if (val === undefined || val === null || String(val).trim() === '') return null;
    const cleanStr = String(val).replace(/,/g, '').trim();
    const n = parseInt(cleanStr, 10);
    if (isNaN(n) || !/^-?\d+$/.test(cleanStr)) {
        const rowText = rowNumber ? `Row ${rowNumber}: ` : '';
        const colText = columnName ? `column '${columnName}'` : 'column';
        throw new Error(`${rowText}Invalid integer value in ${colText} (${JSON.stringify(val)})`);
    }
    return n;
}

function toSafeDecimal(val, rowNumber = null, columnName = null, defaultVal = 0) {
    let row = null;
    let col = null;
    let fallback = defaultVal;

    if (typeof columnName === 'string') {
        row = rowNumber;
        col = columnName;
        fallback = typeof defaultVal === 'number' ? defaultVal : 0;
    } else if (typeof rowNumber === 'number' && typeof columnName !== 'string') {
        fallback = rowNumber;
    }

    if (val === undefined || val === null || String(val).trim() === '') {
        return fallback;
    }

    const cleanStr = String(val).replace(/,/g, '').trim();
    const num = Number(cleanStr);

    if (isNaN(num) || !isFinite(num)) {
        const rowPrefix = row ? `Row ${row}: ` : '';
        const colText = col ? `column '${col}'` : 'bid column';
        throw new Error(`${rowPrefix}Invalid numeric value in ${colText} (${JSON.stringify(val)})`);
    }

    return Number(num.toFixed(2));
}

function runValidations(row) {
    let isValid = true;
    let messages = [];

    // Checked for date errors flagged during parsing
    if (row._dateErrors && row._dateErrors.length > 0) {
        isValid = false;
        messages.push(...row._dateErrors);
    }

    // Required Fields Check
    if (!row.Project || String(row.Project).trim() === '') {
        isValid = false;
        messages.push(`Row ${row.RowNumber}: Missing required column 'Project'`);
    }
    if (!row.ShotName || String(row.ShotName).trim() === '') {
        isValid = false;
        messages.push(`Row ${row.RowNumber}: Missing required column 'Shot Name'`);
    }
    if (!row.Department || String(row.Department).trim() === '') {
        isValid = false;
        messages.push(`Row ${row.RowNumber}: Missing required column 'Department'`);
    }

    // Frame Range Parsing: ONLY if HeadIn & TailOut are completely missing and FrameRange has a range string
    if ((row.HeadIn === undefined || row.HeadIn === null || row.HeadIn === '') &&
        (row.TailOut === undefined || row.TailOut === null || row.TailOut === '') &&
        row.FrameRange) {
        const parts = row.FrameRange.toString().split('-');
        if (parts.length === 2) {
            const h = parseInt(parts[0].trim(), 10);
            const t = parseInt(parts[1].trim(), 10);
            if (!isNaN(h) && !isNaN(t)) {
                row.HeadIn = h;
                row.TailOut = t;
            }
        }
    }

    if (row.FrameRange !== undefined && row.FrameRange !== null) {
        row.FrameRange = row.FrameRange.toString();
    }

    // Bid Fields Validation via toSafeDecimal (empty defaults to 0, malformed raises validation error)
    const bidFields = [
        { name: 'RotoBid', label: 'Roto Bid' },
        { name: 'PaintBid', label: 'Paint Bid' },
        { name: 'CompBid', label: 'Comp Bid' },
        { name: 'CGBid', label: 'CG Bid' }
    ];

    bidFields.forEach(({ name, label }) => {
        try {
            const dec = toSafeDecimal(row[name], row.RowNumber, label, 0);
            if (dec !== null && dec < 0) {
                isValid = false;
                messages.push(`Row ${row.RowNumber}: Negative value in column '${label}' (${dec})`);
            } else {
                row[name] = dec;
            }
        } catch (err) {
            isValid = false;
            messages.push(err.message);
            row[name] = null;
        }
    });

    // Total Bid handling
    let totalBidProvided = false;
    if (row.TotalBid !== undefined && row.TotalBid !== null && String(row.TotalBid).trim() !== '') {
        totalBidProvided = true;
        try {
            const totalDec = toSafeDecimal(row.TotalBid, row.RowNumber, 'Total Bid', 0);
            if (totalDec !== null && totalDec < 0) {
                isValid = false;
                messages.push(`Row ${row.RowNumber}: Negative value in column 'Total Bid' (${totalDec})`);
            } else {
                row.TotalBid = totalDec;
            }
        } catch (err) {
            isValid = false;
            messages.push(err.message);
            row.TotalBid = null;
        }
    }

    // Integer fields (HeadIn, TailOut)
    const intFields = [
        { name: 'HeadIn', label: 'Head In' },
        { name: 'TailOut', label: 'Tail Out' }
    ];
    intFields.forEach(({ name, label }) => {
        if (row[name] !== undefined && row[name] !== null && row[name] !== '') {
            try {
                const intVal = toSafeInt(row[name], row.RowNumber, label);
                if (intVal < 0) {
                    isValid = false;
                    messages.push(`Row ${row.RowNumber}: Negative value in column '${label}' (${intVal})`);
                } else {
                    row[name] = intVal;
                }
            } catch (err) {
                isValid = false;
                messages.push(err.message);
                row[name] = null;
            }
        }
    });

    // Total Validation (tolerant to floating point rounding)
    const roto = Number(row.RotoBid) || 0;
    const paint = Number(row.PaintBid) || 0;
    const comp = Number(row.CompBid) || 0;
    const cg = Number(row.CGBid) || 0;
    const expectedTotal = Number((roto + paint + comp + cg).toFixed(2));

    if (totalBidProvided && row.TotalBid !== null && row.TotalBid !== undefined) {
        const actualTotal = Number(Number(row.TotalBid).toFixed(2));
        if (Math.abs(actualTotal - expectedTotal) > 0.01) {
            isValid = false;
            messages.push(`Row ${row.RowNumber}: Total Bid mismatch. Expected ${expectedTotal}, but got ${actualTotal}`);
        }
    } else if (!totalBidProvided) {
        // If no TotalBid provided in Excel, set it to expected total
        row.TotalBid = expectedTotal;
    }

    return {
        status: isValid ? 'VALID' : 'INVALID',
        message: messages.join(' | ')
    };
}

exports.processUpload = async (file, userId, projectId = null, { pool: externalPool = null } = {}) => {
    const workbook = xlsx.read(file.buffer, { type: 'buffer' });
    const sheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[sheetName];

    const rawData = xlsx.utils.sheet_to_json(sheet);
    if (!rawData || rawData.length === 0) {
        throw new Error("Uploaded Excel file is empty.");
    }

    const rowsToInsert = [];
    let validCount = 0;
    let invalidCount = 0;

    const shotSet = new Set();

    rawData.forEach((rawRow, index) => {
        const row = { RowNumber: index + 2 };
        for (const key of Object.keys(rawRow)) {
            const mappedKey = normalizeHeader(key);
            row[mappedKey] = rawRow[key];
        }

        // Fallbacks if not already mapped
        if (!row.ShotName && row.Shot) row.ShotName = row.Shot;
        if (!row.Episode && row.Reel) row.Episode = row.Reel;

        // Skip completely blank rows
        const hasAnyData = row.ShotName || row.Project || row.Department || row.Episode || 
                           row.SOW || row.Notes || row.Batch || row.Vendor || 
                           row.RotoBid || row.PaintBid || row.CompBid || row.CGBid;
        if (!hasAnyData) {
            return;
        }

        const rawStartDate = row.StartDate;
        const rawETA = row.ETA;
        const rawClientETA = row.ClientETA;
        const rawDeliveryDate = row.DeliveryDate;

        row.StartDate = parseDate(row.StartDate);
        row.ETA = parseDate(row.ETA);
        row.ClientETA = parseDate(row.ClientETA);
        row.DeliveryDate = parseDate(row.DeliveryDate);

        // Check if impossible dates or invalid date formats were rejected
        const dateChecks = [
            { raw: rawStartDate, parsed: row.StartDate, label: 'Start Date' },
            { raw: rawETA, parsed: row.ETA, label: 'ETA' },
            { raw: rawClientETA, parsed: row.ClientETA, label: 'Client ETA' },
            { raw: rawDeliveryDate, parsed: row.DeliveryDate, label: 'Delivery Date' }
        ];

        dateChecks.forEach(({ raw, parsed, label }) => {
            if (raw !== undefined && raw !== null && String(raw).trim() !== '' && !parsed) {
                const clean = String(raw).trim();
                if (!/^(tbd|n\/?a|none|null|-)$/i.test(clean)) {
                    row._dateErrors = row._dateErrors || [];
                    row._dateErrors.push(`Row ${row.RowNumber}: Invalid calendar date in column '${label}' (${JSON.stringify(raw)})`);
                }
            }
        });

        // Ensure SOW and Notes fallback
        if (!row.VFXWorkDescription && row.SOW) {
            row.VFXWorkDescription = row.SOW;
        }

        const validation = runValidations(row);

        // Duplicate detection: Project + Episode + ShotName
        const duplicateKey = `${row.Project || ''}_${row.Episode || ''}_${row.ShotName || ''}`;
        if (duplicateKey !== '__') {
            if (shotSet.has(duplicateKey)) {
                validation.status = 'INVALID';
                validation.message += (validation.message ? ' | ' : '') + `Row ${row.RowNumber}: Duplicate Shot in Project/Reel (${row.ShotName})`;
            } else {
                shotSet.add(duplicateKey);
            }
        }

        row.ValidationStatus = validation.status;
        row.ValidationMessage = validation.message;

        if (row.ValidationStatus === 'VALID') validCount++;
        else invalidCount++;

        rowsToInsert.push(row);
    });

    if (rowsToInsert.length === 0) {
        throw new Error("Uploaded Excel file contains no valid data rows.");
    }

    const pool = externalPool || (await sql.connect(config));
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
        const batchNo = `IMP-${Date.now()}`;
        const batchName = file.originalname;
        const totalRecords = rowsToInsert.length;

        const batchResult = await transaction.request()
            .input('BatchNo', sql.VarChar, batchNo)
            .input('BatchName', sql.VarChar, batchName)
            .input('ProjectID', sql.BigInt, projectId ? parseInt(projectId, 10) : null)
            .input('ImportType', sql.VarChar, 'BidSheet')
            .input('SourceFileName', sql.VarChar, file.originalname)
            .input('TotalRecords', sql.Int, totalRecords)
            .input('SuccessRecords', sql.Int, validCount)
            .input('FailedRecords', sql.Int, invalidCount)
            .input('ImportStatus', sql.VarChar, 'STAGED')
            .input('StartedBy', sql.BigInt, userId)
            .input('StartedOn', sql.DateTime2, new Date())
            .query(`
                INSERT INTO ImportBatch (BatchNo, BatchName, ProjectID, ImportType, SourceFileName, TotalRecords, SuccessRecords, FailedRecords, ImportStatus, StartedBy, StartedOn)
                OUTPUT INSERTED.ImportBatchID
                VALUES (@BatchNo, @BatchName, @ProjectID, @ImportType, @SourceFileName, @TotalRecords, @SuccessRecords, @FailedRecords, @ImportStatus, @StartedBy, @StartedOn)
            `);

        const importBatchId = batchResult.recordset[0].ImportBatchID;


        for (const row of rowsToInsert) {
            await transaction.request()
                .input('ImportBatchID', sql.BigInt, importBatchId)
                .input('RowNumber', sql.Int, row.RowNumber)
                .input('ClientShotName', sql.NVarChar, toSafeString(row.ClientShotName || row.ShotName, 255))
                .input('ShotName', sql.NVarChar, toSafeString(row.ShotName, 255))
                .input('ShotType', sql.NVarChar, toSafeString(row.ShotType, 100))
                .input('Episode', sql.NVarChar, toSafeString(row.Episode, 100))
                .input('FrameRange', sql.NVarChar, toSafeString(row.FrameRange, 100))
                .input('HeadIn', sql.Int, toSafeInt(row.HeadIn))
                .input('TailOut', sql.Int, toSafeInt(row.TailOut))
                .input('CutSummary', sql.NVarChar, toSafeString(row.CutSummary || row.Notes))
                .input('VFXWorkDescription', sql.NVarChar, toSafeString(row.VFXWorkDescription || row.SOW))
                .input('Complexity', sql.NVarChar, toSafeString(row.Complexity, 50))
                .input('RotoBid', sql.Decimal(18, 2), toSafeDecimal(row.RotoBid))
                .input('PaintBid', sql.Decimal(18, 2), toSafeDecimal(row.PaintBid))
                .input('CompBid', sql.Decimal(18, 2), toSafeDecimal(row.CompBid))
                .input('CGBid', sql.Decimal(18, 2), toSafeDecimal(row.CGBid))
                .input('TotalBid', sql.Decimal(18, 2), toSafeDecimal(row.TotalBid))
                .input('Project', sql.NVarChar, toSafeString(row.Project, 255))
                .input('Batch', sql.NVarChar, toSafeString(row.Batch, 255))
                .input('Department', sql.NVarChar, toSafeString(row.Department, 255))
                .input('SOW', sql.NVarChar, toSafeString(row.SOW))
                .input('Notes', sql.NVarChar, toSafeString(row.Notes))
                .input('Vendor', sql.NVarChar, toSafeString(row.Vendor, 255))
                .input('ETA', sql.Date, row.ETA ? new Date(row.ETA) : null)
                .input('Status', sql.NVarChar, toSafeString(row.Status, 100))
                .input('ThumbnailPath', sql.NVarChar, toSafeString(row.ThumbnailPath, 500))
                .input('ValidationStatus', sql.NVarChar, toSafeString(row.ValidationStatus, 50))
                .input('ValidationMessage', sql.NVarChar, toSafeString(row.ValidationMessage))
                .input('CreatedDate', sql.DateTime2, new Date())
                .query(`
                    INSERT INTO ImportBatchRow (
                        ImportBatchID, RowNumber, ClientShotName, ShotName, ShotType, Episode,
                        FrameRange, HeadIn, TailOut, CutSummary, VFXWorkDescription, Complexity,
                        RotoBid, PaintBid, CompBid, CGBid, TotalBid, Project, Batch, Department,
                        SOW, Notes, Vendor, ETA, Status, ThumbnailPath, ValidationStatus, ValidationMessage, CreatedDate
                    ) VALUES (
                        @ImportBatchID, @RowNumber, @ClientShotName, @ShotName, @ShotType, @Episode,
                        @FrameRange, @HeadIn, @TailOut, @CutSummary, @VFXWorkDescription, @Complexity,
                        @RotoBid, @PaintBid, @CompBid, @CGBid, @TotalBid, @Project, @Batch, @Department,
                        @SOW, @Notes, @Vendor, @ETA, @Status, @ThumbnailPath, @ValidationStatus, @ValidationMessage, @CreatedDate
                    )
                `);
        }

        await transaction.commit();

        return {
            ImportBatchID: importBatchId,
            TotalRecords: totalRecords,
            Valid: validCount,
            Invalid: invalidCount,
            Status: 'STAGED'
        };

    } catch (err) {
        await safeRollbackAndRethrow(transaction, err, 'processUpload');
    }
};

async function buildBatchClassificationContext(executor) {
    // Run queries sequentially so callers passing a sql.Transaction never queue concurrent requests on a single TDS connection
    const batchesRes = await new sql.Request(executor).query(`
        SELECT ImportBatchID, BatchNo, BatchName, ProjectID, ImportType, SourceFileName,
               TotalRecords, SuccessRecords, FailedRecords, ImportStatus,
               StartedBy, StartedOn, CompletedOn, Remarks, IsActive, IsDeleted, CreatedDate, ModifiedDate
        FROM ImportBatch
        ORDER BY StartedOn DESC, ImportBatchID DESC
    `);
    const rowsRes = await new sql.Request(executor).query(`
        SELECT BatchRowID, ImportBatchID, RowNumber, Project, Episode, ShotName, ClientShotName,
               RotoBid, PaintBid, CompBid, CGBid, TotalBid, HeadIn, TailOut, FrameRange,
               Department, ETA, ValidationStatus, ValidationMessage
        FROM ImportBatchRow
        ORDER BY ImportBatchID ASC, RowNumber ASC
    `);
    const detailsRes = await new sql.Request(executor).query(`
        SELECT ibd.ImportBatchID, ibd.RowNumber, ibd.EntityCode, ibd.EntityName, ibd.Remarks,
               t.TaskID, t.TaskCode, t.TaskName, t.StatusID, t.ShotID, t.CreatedDate,
               ISNULL(w.StageName, ibd.EntityCode) AS StageName,
               (SELECT COUNT(*) FROM TaskAssignment ta WHERE ta.TaskID = t.TaskID) AS AssignmentCount,
               (SELECT COALESCE(SUM(HoursWorked), 0) FROM TimeLog tl WHERE tl.TaskID = t.TaskID) AS LoggedHours
        FROM ImportBatchDetail ibd
        INNER JOIN TaskMaster t ON t.TaskID = ibd.ImportedRecordID
        LEFT JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
        WHERE ibd.EntityType = 'TASK'
          AND (t.IsActive = 1 OR t.IsActive IS NULL)
          AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
    `);
    const auditRes = await new sql.Request(executor).query(`
        SELECT a.AuditLogID, a.RecordID AS ImportBatchID, a.ActionType, a.ChangedBy, a.ChangedDate, a.Remarks,
               u.FullName AS ChangedByName
        FROM AuditLog a
        LEFT JOIN UserMaster u ON a.ChangedBy = u.UserId
        WHERE a.TableName = 'ImportBatch' AND a.ActionType = 'CANCEL_IMPORT'
        ORDER BY a.ChangedDate DESC, a.AuditLogID DESC
    `);
    const projectsRes = await new sql.Request(executor).query(`SELECT ProjectId, ProjectCode, ProjectName FROM ProjectMaster`);
    const shotsRes = await new sql.Request(executor).query(`
        SELECT s.ShotId, s.SequenceId, s.ShotCode, seq.SequenceCode, seq.SequenceName, r.ReelName, pm.ProjectId
        FROM ShotMaster s
        INNER JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
        INNER JOIN ReelMaster r ON seq.ReelId = r.ReelId
        INNER JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
    `);
    const tasksRes = await new sql.Request(executor).query(`
        SELECT t.TaskID, t.ShotID, t.TaskCode, t.TaskName, t.StatusID, t.CreatedDate, w.StageName,
               (SELECT COUNT(*) FROM TaskAssignment ta WHERE ta.TaskID = t.TaskID) AS AssignmentCount,
               (SELECT COALESCE(SUM(HoursWorked), 0) FROM TimeLog tl WHERE tl.TaskID = t.TaskID) AS LoggedHours
        FROM TaskMaster t
        INNER JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
        WHERE (t.IsActive = 1 OR t.IsActive IS NULL)
          AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
    `);

    const rowsByBatch = new Map();
    for (const r of rowsRes.recordset || []) {
        const bid = Number(r.ImportBatchID);
        if (!rowsByBatch.has(bid)) rowsByBatch.set(bid, []);
        rowsByBatch.get(bid).push(r);
    }

    const detailTasksByBatch = new Map();
    for (const d of detailsRes.recordset || []) {
        const bid = Number(d.ImportBatchID);
        if (!detailTasksByBatch.has(bid)) detailTasksByBatch.set(bid, []);
        detailTasksByBatch.get(bid).push(d);
    }

    const auditByBatch = new Map();
    for (const a of auditRes.recordset || []) {
        const bid = Number(a.ImportBatchID);
        if (!auditByBatch.has(bid)) auditByBatch.set(bid, a);
    }

    const projLookup = new Map();
    for (const p of projectsRes.recordset || []) {
        if (p.ProjectCode) projLookup.set(String(p.ProjectCode).trim().toLowerCase(), Number(p.ProjectId));
        if (p.ProjectName) projLookup.set(String(p.ProjectName).trim().toLowerCase(), Number(p.ProjectId));
    }

    const shotsByProjectShotCode = new Map();
    for (const s of shotsRes.recordset || []) {
        const key = `${s.ProjectId}|${String(s.ShotCode || '').trim().toLowerCase()}`;
        if (!shotsByProjectShotCode.has(key)) shotsByProjectShotCode.set(key, []);
        shotsByProjectShotCode.get(key).push(s);
    }

    const tasksByShotStage = new Map();
    for (const t of tasksRes.recordset || []) {
        const key = `${t.ShotID}|${String(t.StageName || '').trim().toLowerCase()}`;
        if (!tasksByShotStage.has(key)) tasksByShotStage.set(key, []);
        tasksByShotStage.get(key).push(t);
    }

    const resolveShotsForBatchRow = (batchProjectId, row) => {
        const shotCode = (row.ShotName || row.ClientShotName || '').trim().toLowerCase();
        if (!shotCode) return [];
        const pid = batchProjectId || (row.Project ? projLookup.get(String(row.Project).trim().toLowerCase()) : null);
        if (!pid) return [];
        const candidates = shotsByProjectShotCode.get(`${pid}|${shotCode}`) || [];
        const ep = (row.Episode || '').trim().toLowerCase();
        if (ep) {
            return candidates.filter((c) =>
                String(c.ReelName || '').trim().toLowerCase() === ep ||
                String(c.SequenceCode || '').trim().toLowerCase() === ep ||
                String(c.SequenceName || '').trim().toLowerCase() === ep
            );
        }
        const r01 = candidates.filter((c) =>
            String(c.ReelName || '').trim().toLowerCase() === 'r01' ||
            String(c.SequenceCode || '').trim().toLowerCase() === 'r01'
        );
        return r01.length > 0 ? r01 : candidates;
    };

    // Map shotId|stageName -> Set of approved non-cancelled ImportBatchIDs claiming it
    const shotStageOwners = new Map();
    for (const b of batchesRes.recordset || []) {
        if (String(b.ImportStatus || '').toUpperCase() !== 'APPROVED') continue;
        const bid = Number(b.ImportBatchID);
        const bRows = rowsByBatch.get(bid) || [];
        for (const r of bRows) {
            const matchedShots = resolveShotsForBatchRow(b.ProjectID ? Number(b.ProjectID) : null, r);
            if (matchedShots.length !== 1) continue;
            for (const slot of getBatchRowDeptSlots(r)) {
                const key = `${matchedShots[0].ShotId}|${slot.stageName.toLowerCase()}`;
                if (!shotStageOwners.has(key)) shotStageOwners.set(key, new Set());
                shotStageOwners.get(key).add(bid);
            }
        }
    }

    return {
        batches: batchesRes.recordset || [],
        rowsByBatch,
        detailTasksByBatch,
        auditByBatch,
        resolveShotsForBatchRow,
        tasksByShotStage,
        shotStageOwners
    };
}

function classifySingleBatch(batch, ctx, includeLinkedTasks = false) {
    const batchId = Number(batch.ImportBatchID);
    const rows = ctx.rowsByBatch.get(batchId) || [];
    const rowStats = evaluateRowSetValidation(rows);
    const rawStatus = String(batch.ImportStatus || '').trim().toUpperCase();
    const audit = ctx.auditByBatch.get(batchId) || null;

    let cancellationAudit = null;
    if (audit) {
        cancellationAudit = {
            cancelledBy: audit.ChangedBy ? Number(audit.ChangedBy) : null,
            cancelledByName: audit.ChangedByName || (audit.ChangedBy ? `User #${audit.ChangedBy}` : 'Admin'),
            cancelledAt: audit.ChangedDate,
            reason: audit.Remarks || batch.Remarks || ''
        };
    } else if (rawStatus === 'CANCELLED' && batch.Remarks) {
        cancellationAudit = {
            cancelledBy: null,
            cancelledByName: 'Admin',
            cancelledAt: batch.ModifiedDate || null,
            reason: batch.Remarks
        };
    }

    if (rawStatus === 'CANCELLED') {
        return {
            importBatchId: batchId,
            effectiveStatus: 'CANCELLED',
            isCancellable: false,
            requiresManualReview: false,
            totalRows: rowStats.totalRows,
            validRows: rowStats.validRows,
            invalidRows: rowStats.invalidRows,
            expectedTaskCount: rowStats.expectedTaskCount,
            createdTaskCount: 0,
            uncreatedTaskCount: rowStats.expectedTaskCount,
            ownershipMode: 'CANCELLED',
            ownershipReason: 'This import batch has already been cancelled.',
            blockReason: 'Import batch is already CANCELLED.',
            cancellationAudit,
            linkedTasks: []
        };
    }

    if (rawStatus === 'STAGED' || rawStatus === 'PENDING' || rawStatus === 'VALIDATION_FAILED') {
        const effectiveStatus = (rowStats.totalRows === 0 || rowStats.invalidRows > 0)
            ? 'VALIDATION_FAILED'
            : 'STAGED';
        return {
            importBatchId: batchId,
            effectiveStatus,
            isCancellable: true,
            requiresManualReview: false,
            totalRows: rowStats.totalRows,
            validRows: rowStats.validRows,
            invalidRows: rowStats.invalidRows,
            expectedTaskCount: rowStats.expectedTaskCount,
            createdTaskCount: 0,
            uncreatedTaskCount: rowStats.expectedTaskCount,
            ownershipMode: 'PRE_APPROVAL',
            ownershipReason: 'Batch has not been approved; zero tasks were created by this import.',
            blockReason: null,
            cancellationAudit: null,
            linkedTasks: []
        };
    }

    if (rawStatus === 'APPROVED') {
        // 1. Prefer exact ImportBatchDetail TaskID mapping
        const detailTasks = ctx.detailTasksByBatch.get(batchId) || [];
        const uniqueDetailMap = new Map();
        for (const dt of detailTasks) {
            uniqueDetailMap.set(Number(dt.TaskID), {
                taskId: Number(dt.TaskID),
                taskCode: dt.TaskCode,
                taskName: dt.TaskName,
                stageName: dt.StageName,
                statusId: Number(dt.StatusID || 1),
                assignmentCount: Number(dt.AssignmentCount || 0),
                loggedHours: Number(dt.LoggedHours || 0),
                ownershipSource: 'ImportBatchDetail'
            });
        }

        if (uniqueDetailMap.size > 0) {
            const linkedTasks = Array.from(uniqueDetailMap.values());
            const createdTaskCount = linkedTasks.length;
            const uncreatedTaskCount = Math.max(0, rowStats.expectedTaskCount - createdTaskCount);
            const effectiveStatus = createdTaskCount < rowStats.expectedTaskCount ? 'PARTIALLY_CREATED' : 'TASKS_CREATED';
            return {
                importBatchId: batchId,
                effectiveStatus,
                isCancellable: false,
                requiresManualReview: true,
                totalRows: rowStats.totalRows,
                validRows: rowStats.validRows,
                invalidRows: rowStats.invalidRows,
                expectedTaskCount: rowStats.expectedTaskCount,
                createdTaskCount,
                uncreatedTaskCount,
                ownershipMode: 'DETAIL_TRACKED',
                ownershipReason: `${createdTaskCount} active production task(s) are directly linked via ImportBatchDetail.`,
                blockReason: effectiveStatus === 'PARTIALLY_CREATED'
                    ? `Cannot cancel batch: ${createdTaskCount} production task(s) already created and ${uncreatedTaskCount} uncreated task(s) remain. Manual investigation is required.`
                    : `Cannot cancel batch: ${createdTaskCount} production task(s) already exist. Use the controlled reversal investigation workflow.`,
                cancellationAudit: null,
                linkedTasks: includeLinkedTasks ? linkedTasks : []
            };
        }

        // 2. Historical / Pre-Detail APPROVED batch: never assume ownership from ShotCode/TaskCode alone
        if (rowStats.totalRows === 0 || !batch.ProjectID) {
            return {
                importBatchId: batchId,
                effectiveStatus: 'NEEDS_REVIEW',
                isCancellable: false,
                requiresManualReview: true,
                totalRows: rowStats.totalRows,
                validRows: rowStats.validRows,
                invalidRows: rowStats.invalidRows,
                expectedTaskCount: rowStats.expectedTaskCount,
                createdTaskCount: 0,
                uncreatedTaskCount: rowStats.expectedTaskCount,
                ownershipMode: 'AMBIGUOUS',
                ownershipReason: 'Approved batch lacks ProjectID or row records; task ownership cannot be reliably established.',
                blockReason: 'Cannot cancel batch automatically: historical batch lacks verifiable Project/row ownership metadata (NEEDS_REVIEW).',
                cancellationAudit: null,
                linkedTasks: []
            };
        }

        let hasAmbiguity = false;
        let sharedBatchOverlap = false;
        let preExistingTask = false;
        const matchedTaskMap = new Map();
        const batchStartMs = batch.StartedOn ? new Date(batch.StartedOn).getTime() : null;

        for (const r of rows) {
            if (r.ValidationStatus !== 'VALID') continue;
            const slots = getBatchRowDeptSlots(r);
            if (slots.length === 0) continue;

            const shots = ctx.resolveShotsForBatchRow(Number(batch.ProjectID), r);
            if (shots.length > 1) {
                hasAmbiguity = true;
                continue;
            }
            if (shots.length === 0) {
                continue;
            }

            const shotId = shots[0].ShotId;
            for (const slot of slots) {
                const ownerKey = `${shotId}|${slot.stageName.toLowerCase()}`;
                const owners = ctx.shotStageOwners.get(ownerKey);
                if (owners && owners.size > 1) {
                    sharedBatchOverlap = true;
                }
                const foundTasks = ctx.tasksByShotStage.get(ownerKey) || [];
                for (const t of foundTasks) {
                    const tCreatedMs = t.CreatedDate ? new Date(t.CreatedDate).getTime() : null;
                    if (batchStartMs && tCreatedMs && tCreatedMs < (batchStartMs - 60000)) {
                        preExistingTask = true;
                    }
                    matchedTaskMap.set(Number(t.TaskID), {
                        taskId: Number(t.TaskID),
                        taskCode: t.TaskCode,
                        taskName: t.TaskName,
                        stageName: t.StageName,
                        statusId: Number(t.StatusID || 1),
                        assignmentCount: Number(t.AssignmentCount || 0),
                        loggedHours: Number(t.LoggedHours || 0),
                        ownershipSource: 'HistoricalHierarchyMatch'
                    });
                }
            }
        }

        const matchedTasks = Array.from(matchedTaskMap.values());
        if (hasAmbiguity || sharedBatchOverlap || preExistingTask) {
            const reasons = [];
            if (hasAmbiguity) reasons.push('multiple ShotMaster matches');
            if (sharedBatchOverlap) reasons.push('multiple approved batches share the same shot/department');
            if (preExistingTask) reasons.push('matching tasks predate this batch import');
            return {
                importBatchId: batchId,
                effectiveStatus: 'NEEDS_REVIEW',
                isCancellable: false,
                requiresManualReview: true,
                totalRows: rowStats.totalRows,
                validRows: rowStats.validRows,
                invalidRows: rowStats.invalidRows,
                expectedTaskCount: rowStats.expectedTaskCount,
                createdTaskCount: matchedTasks.length,
                uncreatedTaskCount: Math.max(0, rowStats.expectedTaskCount - matchedTasks.length),
                ownershipMode: 'AMBIGUOUS',
                ownershipReason: `Ambiguous historical task ownership (${reasons.join('; ')}); blocked for manual review.`,
                blockReason: `Cannot cancel batch: historical task ownership is ambiguous (${reasons.join('; ')}). Manual investigation is required.`,
                cancellationAudit: null,
                linkedTasks: includeLinkedTasks ? matchedTasks : []
            };
        }

        if (matchedTasks.length === 0) {
            return {
                importBatchId: batchId,
                effectiveStatus: 'APPROVED',
                isCancellable: true,
                requiresManualReview: false,
                totalRows: rowStats.totalRows,
                validRows: rowStats.validRows,
                invalidRows: rowStats.invalidRows,
                expectedTaskCount: rowStats.expectedTaskCount,
                createdTaskCount: 0,
                uncreatedTaskCount: rowStats.expectedTaskCount,
                ownershipMode: 'VERIFIED_ZERO_TASKS',
                ownershipReason: 'Approved batch with zero matching production tasks verified.',
                blockReason: null,
                cancellationAudit: null,
                linkedTasks: []
            };
        }

        const createdTaskCount = matchedTasks.length;
        const uncreatedTaskCount = Math.max(0, rowStats.expectedTaskCount - createdTaskCount);
        const effectiveStatus = createdTaskCount < rowStats.expectedTaskCount ? 'PARTIALLY_CREATED' : 'TASKS_CREATED';
        return {
            importBatchId: batchId,
            effectiveStatus,
            isCancellable: false,
            requiresManualReview: true,
            totalRows: rowStats.totalRows,
            validRows: rowStats.validRows,
            invalidRows: rowStats.invalidRows,
            expectedTaskCount: rowStats.expectedTaskCount,
            createdTaskCount,
            uncreatedTaskCount,
            ownershipMode: 'HISTORICAL_DETERMINISTIC',
            ownershipReason: `${createdTaskCount} production task(s) exist for this batch.`,
            blockReason: effectiveStatus === 'PARTIALLY_CREATED'
                ? `Cannot cancel batch: ${createdTaskCount} production task(s) created and ${uncreatedTaskCount} uncreated task(s) remain. Manual investigation is required.`
                : `Cannot cancel batch: ${createdTaskCount} production task(s) already exist. Use the controlled reversal investigation workflow.`,
            cancellationAudit: null,
            linkedTasks: includeLinkedTasks ? matchedTasks : []
        };
    }

    return {
        importBatchId: batchId,
        effectiveStatus: 'NEEDS_REVIEW',
        isCancellable: false,
        requiresManualReview: true,
        totalRows: rowStats.totalRows,
        validRows: rowStats.validRows,
        invalidRows: rowStats.invalidRows,
        expectedTaskCount: rowStats.expectedTaskCount,
        createdTaskCount: 0,
        uncreatedTaskCount: rowStats.expectedTaskCount,
        ownershipMode: 'UNKNOWN_STATUS',
        ownershipReason: `Unrecognized batch status '${batch.ImportStatus}'.`,
        blockReason: `Cannot cancel batch in unrecognized status '${batch.ImportStatus}'.`,
        cancellationAudit: null,
        linkedTasks: []
    };
}

exports.getBatches = async ({ pool: externalPool = null } = {}) => {
    const pool = externalPool || (await sql.connect(config));
    const ctx = await buildBatchClassificationContext(pool);

    return ctx.batches.map((b) => {
        const cls = classifySingleBatch(b, ctx, false);
        return {
            ImportBatchID: Number(b.ImportBatchID),
            BatchNo: b.BatchNo,
            BatchName: b.BatchName,
            SourceFileName: b.SourceFileName || b.BatchName,
            ImportType: b.ImportType,
            ProjectID: b.ProjectID ? Number(b.ProjectID) : null,
            TotalRecords: cls.totalRows || Number(b.TotalRecords || 0),
            SuccessRecords: cls.validRows,
            FailedRecords: cls.invalidRows,
            ImportStatus: b.ImportStatus,
            EffectiveStatus: cls.effectiveStatus,
            ExpectedTaskCount: cls.expectedTaskCount,
            CreatedTaskCount: cls.createdTaskCount,
            UncreatedTaskCount: cls.uncreatedTaskCount,
            IsCancellable: cls.isCancellable,
            RequiresManualReview: cls.requiresManualReview,
            OwnershipReason: cls.ownershipReason,
            IsActive: b.IsActive !== false && b.IsActive !== 0,
            StartedOn: b.StartedOn,
            ModifiedDate: b.ModifiedDate,
            Remarks: b.Remarks,
            CancellationAudit: cls.cancellationAudit
        };
    });
};

exports.getBatchDetails = async (batchId, { pool: externalPool = null } = {}) => {
    const pool = externalPool || (await sql.connect(config));
    const ctx = await buildBatchClassificationContext(pool);
    const batch = ctx.batches.find((b) => Number(b.ImportBatchID) === Number(batchId));
    if (!batch) return null;
    const cls = classifySingleBatch(batch, ctx, true);
    return {
        ...batch,
        EffectiveStatus: cls.effectiveStatus,
        ActualTotalRows: cls.totalRows,
        ActualValidRows: cls.validRows,
        ActualInvalidRows: cls.invalidRows,
        ExpectedTaskCount: cls.expectedTaskCount,
        CreatedTaskCount: cls.createdTaskCount,
        UncreatedTaskCount: cls.uncreatedTaskCount,
        IsCancellable: cls.isCancellable,
        RequiresManualReview: cls.requiresManualReview,
        OwnershipMode: cls.ownershipMode,
        OwnershipReason: cls.ownershipReason,
        BlockReason: cls.blockReason,
        CancellationAudit: cls.cancellationAudit,
        LinkedTasks: cls.linkedTasks
    };
};

exports.getBatchRows = async (batchId, { pool: externalPool = null } = {}) => {
    const pool = externalPool || (await sql.connect(config));
    const result = await pool.request()
        .input('BatchID', sql.BigInt, batchId)
        .query(`
            SELECT * FROM ImportBatchRow WHERE ImportBatchID = @BatchID ORDER BY RowNumber ASC
        `);
    return result.recordset;
};

exports.updateRow = async (rowId, updates, { pool: externalPool = null } = {}) => {
    const pool = externalPool || (await sql.connect(config));
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
        // 1. Fetch current row
        const currentReq = new sql.Request(transaction);
        currentReq.input('RowID', sql.BigInt, rowId);
        const currentRowRes = await currentReq.query(`
            SELECT * FROM ImportBatchRow WITH (UPDLOCK, HOLDLOCK) WHERE BatchRowID = @RowID
        `);
        if (!currentRowRes.recordset || currentRowRes.recordset.length === 0) {
            const err = new Error(`ImportBatchRow with ID ${rowId} not found.`);
            err.statusCode = 404;
            throw err;
        }
        const currentRow = currentRowRes.recordset[0];

        await acquireBatchAppLock(transaction, currentRow.ImportBatchID);
        const batchStateRes = await new sql.Request(transaction)
            .input('LockBatchID', sql.BigInt, currentRow.ImportBatchID)
            .query(`SELECT ImportBatchID, BatchNo, ImportStatus FROM ImportBatch WITH (UPDLOCK, HOLDLOCK) WHERE ImportBatchID = @LockBatchID`);
        if (batchStateRes.recordset?.[0]?.ImportStatus === 'CANCELLED') {
            throw createImportError(409, `Cannot modify rows belonging to CANCELLED ImportBatch ${batchStateRes.recordset[0].BatchNo}.`);
        }

        // 2. Compute merged values and recalculate dependent fields
        const safeVal = (newVal, oldVal) => (newVal !== undefined ? newVal : oldVal);

        const project = safeVal(updates.Project, currentRow.Project);
        const episode = safeVal(updates.Episode, currentRow.Episode);
        const shotName = safeVal(updates.ShotName, currentRow.ShotName);
        const shotNameChanged = updates.ShotName !== undefined &&
            String(updates.ShotName || '').trim() !== String(currentRow.ShotName || '').trim();
        const clientShotName = (shotNameChanged && (updates.ClientShotName === undefined || updates.ClientShotName === currentRow.ClientShotName))
            ? shotName
            : safeVal(updates.ClientShotName, currentRow.ClientShotName || shotName);
        const batch = safeVal(updates.Batch, currentRow.Batch);
        const department = safeVal(updates.Department, currentRow.Department);
        const sow = safeVal(updates.SOW, currentRow.SOW);
        const notes = safeVal(updates.Notes, currentRow.Notes);
        const vendor = safeVal(updates.Vendor, currentRow.Vendor);
        const complexity = safeVal(updates.Complexity, currentRow.Complexity);
        const status = safeVal(updates.Status, currentRow.Status);

        // Date handling for ETA: strictly validate using parseDate()
        let finalEta = null;
        if (updates.ETA !== undefined) {
            if (updates.ETA === null || String(updates.ETA).trim() === '') {
                finalEta = null; // explicit clear
            } else {
                const parsed = parseDate(updates.ETA);
                if (!parsed) {
                    const err = new Error(`Invalid calendar date for ETA: "${updates.ETA}". Please provide a valid calendar date in DD/MM/YYYY or YYYY-MM-DD format.`);
                    err.statusCode = 400;
                    throw err;
                }
                finalEta = parsed;
            }
        } else {
            finalEta = parseDate(currentRow.ETA);
        }

        // Numeric Bids
        let rotoBid, paintBid, compBid, cgBid;
        try {
            rotoBid = updates.RotoBid !== undefined ? toSafeDecimal(updates.RotoBid, currentRow.RowNumber, 'RotoBid', 0) : toSafeDecimal(currentRow.RotoBid, currentRow.RowNumber, 'RotoBid', 0);
            paintBid = updates.PaintBid !== undefined ? toSafeDecimal(updates.PaintBid, currentRow.RowNumber, 'PaintBid', 0) : toSafeDecimal(currentRow.PaintBid, currentRow.RowNumber, 'PaintBid', 0);
            compBid = updates.CompBid !== undefined ? toSafeDecimal(updates.CompBid, currentRow.RowNumber, 'CompBid', 0) : toSafeDecimal(currentRow.CompBid, currentRow.RowNumber, 'CompBid', 0);
            cgBid = updates.CGBid !== undefined ? toSafeDecimal(updates.CGBid, currentRow.RowNumber, 'CGBid', 0) : toSafeDecimal(currentRow.CGBid, currentRow.RowNumber, 'CGBid', 0);
        } catch (e) {
            e.statusCode = 400;
            throw e;
        }

        // Dependent calculation: TotalBid = RotoBid + PaintBid + CompBid + CGBid
        const calculatedTotalBid = Number((rotoBid + paintBid + compBid + cgBid).toFixed(2));
        const totalBid = calculatedTotalBid;

        // HeadIn, TailOut, FrameRange
        let headIn = currentRow.HeadIn;
        let tailOut = currentRow.TailOut;
        try {
            if (updates.HeadIn !== undefined) {
                headIn = (updates.HeadIn !== null && String(updates.HeadIn).trim() !== '') ? toSafeInt(updates.HeadIn, currentRow.RowNumber, 'HeadIn') : null;
            }
            if (updates.TailOut !== undefined) {
                tailOut = (updates.TailOut !== null && String(updates.TailOut).trim() !== '') ? toSafeInt(updates.TailOut, currentRow.RowNumber, 'TailOut') : null;
            }
        } catch (e) {
            e.statusCode = 400;
            throw e;
        }
        let frameRange = updates.FrameRange !== undefined ? updates.FrameRange : currentRow.FrameRange;

        // Dependent calculation: FrameRange from HeadIn and TailOut
        if (headIn !== null && tailOut !== null && !isNaN(headIn) && !isNaN(tailOut)) {
            const calculatedDuration = tailOut - headIn + 1;
            if (updates.FrameRange === undefined || updates.FrameRange === null || updates.FrameRange === '') {
                frameRange = String(calculatedDuration);
            }
        }

        // Run existing validation rules on merged data
        const mergedRowForValidation = {
            RowNumber: currentRow.RowNumber,
            Project: project,
            Episode: episode,
            ShotName: shotName,
            ClientShotName: clientShotName,
            Department: department,
            HeadIn: headIn,
            TailOut: tailOut,
            FrameRange: frameRange,
            RotoBid: rotoBid,
            PaintBid: paintBid,
            CompBid: compBid,
            CGBid: cgBid,
            TotalBid: totalBid
        };
        const validation = runValidations(mergedRowForValidation);
        if (validation.status !== 'VALID') {
            const err = new Error(`Row validation failed: ${validation.message || 'Invalid row data'}`);
            err.statusCode = 400;
            throw err;
        }

        // 3. Resolve Project and detect cross-project conflicts (Check 1)
        const batchReq = new sql.Request(transaction);
        batchReq.input('BatchID', sql.BigInt, currentRow.ImportBatchID);
        const batchRes = await batchReq.query(`
            SELECT ImportBatchID, ProjectID FROM ImportBatch WHERE ImportBatchID = @BatchID
        `);
        const batchProjectId = batchRes.recordset?.[0]?.ProjectID || null;

        let resolvedProjectId = null;
        let resolvedProjectCode = null;

        let editedProj = null;
        if (project && String(project).trim() !== '') {
            const epReq = new sql.Request(transaction);
            epReq.input('ProjectVal', sql.NVarChar(255), String(project).trim());
            const epRes = await epReq.query(`
                SELECT ProjectId, ProjectCode, ProjectName
                FROM ProjectMaster
                WHERE ProjectCode = @ProjectVal OR ProjectName = @ProjectVal OR CAST(ProjectId AS NVARCHAR(50)) = @ProjectVal
            `);
            if (epRes.recordset && epRes.recordset.length > 0) {
                editedProj = epRes.recordset[0];
            }
        }

        if (batchProjectId) {
            const bpReq = new sql.Request(transaction);
            bpReq.input('BatchProjectId', sql.BigInt, batchProjectId);
            const bpRes = await bpReq.query(`
                SELECT ProjectId, ProjectCode, ProjectName FROM ProjectMaster WHERE ProjectId = @BatchProjectId
            `);
            const batchProj = bpRes.recordset?.[0];

            if (editedProj && String(editedProj.ProjectId) !== String(batchProjectId)) {
                const err = new Error(
                    `Project conflict: ImportBatch ${currentRow.ImportBatchID} belongs to Project "${batchProj?.ProjectCode}" (ID: ${batchProjectId}), ` +
                    `but edited row specifies Project "${project}" (ID: ${editedProj.ProjectId}). Cross-project reassignment is prohibited.`
                );
                err.statusCode = 400;
                throw err;
            }
            resolvedProjectId = batchProjectId;
            resolvedProjectCode = batchProj?.ProjectCode;
        } else if (editedProj) {
            resolvedProjectId = editedProj.ProjectId;
            resolvedProjectCode = editedProj.ProjectCode;
        } else {
            const err = new Error(`Cannot resolve Project for row ${rowId}. Project "${project}" does not exist in ProjectMaster.`);
            err.statusCode = 400;
            throw err;
        }

        // 4. Update ImportBatchRow in SQL Server
        const updateRowReq = new sql.Request(transaction);
        updateRowReq.input('RowID', sql.BigInt, rowId);
        updateRowReq.input('Project', sql.NVarChar(255), toSafeString(project, 255));
        updateRowReq.input('Episode', sql.NVarChar(100), toSafeString(episode, 100));
        updateRowReq.input('ShotName', sql.NVarChar(255), toSafeString(shotName, 255));
        updateRowReq.input('ClientShotName', sql.NVarChar(255), toSafeString(clientShotName, 255));
        updateRowReq.input('Batch', sql.NVarChar(255), toSafeString(batch, 255));
        updateRowReq.input('Department', sql.NVarChar(255), toSafeString(department, 255));
        updateRowReq.input('HeadIn', sql.Int, toSafeInt(headIn));
        updateRowReq.input('TailOut', sql.Int, toSafeInt(tailOut));
        updateRowReq.input('FrameRange', sql.NVarChar(100), toSafeString(frameRange, 100));
        updateRowReq.input('SOW', sql.NVarChar, toSafeString(sow));
        updateRowReq.input('Notes', sql.NVarChar, toSafeString(notes));
        updateRowReq.input('Vendor', sql.NVarChar(255), toSafeString(vendor, 255));
        updateRowReq.input('Complexity', sql.NVarChar(50), toSafeString(complexity, 50));
        updateRowReq.input('RotoBid', sql.Decimal(10, 2), toSafeDecimal(rotoBid));
        updateRowReq.input('PaintBid', sql.Decimal(10, 2), toSafeDecimal(paintBid));
        updateRowReq.input('CompBid', sql.Decimal(10, 2), toSafeDecimal(compBid));
        updateRowReq.input('CGBid', sql.Decimal(10, 2), toSafeDecimal(cgBid));
        updateRowReq.input('TotalBid', sql.Decimal(10, 2), toSafeDecimal(totalBid));
        updateRowReq.input('ETA', sql.Date, finalEta);
        updateRowReq.input('Status', sql.NVarChar(100), toSafeString(status, 100));
        updateRowReq.input('ValidationStatus', sql.NVarChar(50), toSafeString(validation.status, 50));
        updateRowReq.input('ValidationMessage', sql.NVarChar, toSafeString(validation.message));

        await updateRowReq.query(`
            UPDATE ImportBatchRow SET
                Project = @Project,
                Episode = @Episode,
                ShotName = @ShotName,
                ClientShotName = @ClientShotName,
                Batch = @Batch,
                Department = @Department,
                HeadIn = @HeadIn,
                TailOut = @TailOut,
                FrameRange = @FrameRange,
                SOW = @SOW,
                Notes = @Notes,
                Vendor = @Vendor,
                Complexity = @Complexity,
                RotoBid = @RotoBid,
                PaintBid = @PaintBid,
                CompBid = @CompBid,
                CGBid = @CGBid,
                TotalBid = @TotalBid,
                ETA = @ETA,
                Status = @Status,
                ValidationStatus = @ValidationStatus,
                ValidationMessage = @ValidationMessage
            WHERE BatchRowID = @RowID
        `);

        // 5. Resolve existing shot strictly via Project -> Reel/Sequence -> ShotCode business key (Checks 1, 2)
        const oldShotCode = (currentRow.ShotName || currentRow.ClientShotName || '').trim();
        const newShotCode = (shotName || clientShotName || oldShotCode).trim();
        const oldEpisode = (currentRow.Episode || '').trim();
        const newEpisode = (episode || '').trim();
        const duration = (headIn !== null && tailOut !== null && !isNaN(headIn) && !isNaN(tailOut)) ? (tailOut - headIn + 1) : null;
        const description = (sow || notes || '').trim();
        const dueDate = finalEta;

        let shotId = null;
        let sequenceId = null;
        let matchedShot = null;

        if (newShotCode === oldShotCode) {
            const matches = await findShotsByBusinessKey(transaction, resolvedProjectId, oldEpisode, oldShotCode);
            if (matches.length > 1) {
                const err = new Error(
                    `Ambiguous shot match: Found ${matches.length} matching shots for "${oldShotCode}" ` +
                    `in Project "${resolvedProjectCode}"${oldEpisode ? ` (Reel/Sequence "${oldEpisode}")` : ''}: ` +
                    `${formatShotConflictDetails(matches)}. Duplicate shots detected; update halted.`
                );
                err.statusCode = 400;
                throw err;
            }
            if (matches.length === 1) {
                matchedShot = matches[0];
            }
        } else {
            const oldMatches = await findShotsByBusinessKey(transaction, resolvedProjectId, oldEpisode, oldShotCode);
            if (oldMatches.length > 1) {
                const err = new Error(
                    `Ambiguous source shot match: Found ${oldMatches.length} matching shots for "${oldShotCode}" ` +
                    `in Project "${resolvedProjectCode}"${oldEpisode ? ` (Reel/Sequence "${oldEpisode}")` : ''}: ` +
                    `${formatShotConflictDetails(oldMatches)}. Duplicate shots detected; update halted.`
                );
                err.statusCode = 400;
                throw err;
            }

            const targetEpForNew = newEpisode || oldEpisode;
            const newMatches = await findShotsByBusinessKey(transaction, resolvedProjectId, targetEpForNew, newShotCode);
            if (newMatches.length > 1) {
                const err = new Error(
                    `Ambiguous target shot match: Found ${newMatches.length} matching shots for "${newShotCode}" ` +
                    `in Project "${resolvedProjectCode}"${targetEpForNew ? ` (Reel/Sequence "${targetEpForNew}")` : ''}: ` +
                    `${formatShotConflictDetails(newMatches)}. Duplicate shots detected; update halted.`
                );
                err.statusCode = 400;
                throw err;
            }

            if (oldMatches.length === 1 && newMatches.length === 1 && String(oldMatches[0].ShotId) !== String(newMatches[0].ShotId)) {
                const err = new Error(
                    `Shot rename conflict in Project "${resolvedProjectCode}": Cannot rename "${oldShotCode}" ` +
                    `[${formatShotConflictDetails(oldMatches)}] to "${newShotCode}" because another shot already exists ` +
                    `with that name [${formatShotConflictDetails(newMatches)}]. Update halted.`
                );
                err.statusCode = 400;
                throw err;
            }

            matchedShot = oldMatches[0] || newMatches[0] || null;
        }

        if (matchedShot) {
            shotId = matchedShot.ShotId;
            sequenceId = matchedShot.SequenceId;

            // In-place update of ShotMaster
            const updateShotReq = new sql.Request(transaction);
            updateShotReq.input('ShotId', sql.BigInt, shotId);
            updateShotReq.input('ShotCode', sql.NVarChar(100), newShotCode);
            updateShotReq.input('FrameStart', sql.Int, headIn);
            updateShotReq.input('FrameEnd', sql.Int, tailOut);
            updateShotReq.input('Duration', sql.Int, duration);
            await updateShotReq.query(`
                UPDATE ShotMaster
                SET ShotCode = @ShotCode,
                    FrameStart = COALESCE(@FrameStart, FrameStart),
                    FrameEnd = COALESCE(@FrameEnd, FrameEnd),
                    Duration = COALESCE(@Duration, Duration)
                WHERE ShotId = @ShotId
            `);
        }

        // 6. Reel change validation — NO auto-creation of ReelMaster or SequenceMaster (Check 7)
        const isEpisodeExplicitlyChanged = (updates.Episode !== undefined && updates.Episode !== null) &&
            String(updates.Episode).trim() !== String(currentRow.Episode || '').trim();

        if (shotId && sequenceId && episode) {
            const seqCheckReq = new sql.Request(transaction);
            seqCheckReq.input('SequenceId', sql.BigInt, sequenceId);
            const seqCheckRes = await seqCheckReq.query(`
                SELECT seq.SequenceId, seq.SequenceCode, r.ReelId, r.ReelName, r.ProjectId
                FROM SequenceMaster seq
                JOIN ReelMaster r ON seq.ReelId = r.ReelId
                WHERE seq.SequenceId = @SequenceId
            `);

            if (seqCheckRes.recordset && seqCheckRes.recordset.length > 0) {
                const currentSeq = seqCheckRes.recordset[0];
                const reelName = episode.trim();

                if (currentSeq.ReelName !== reelName) {
                    const findReelReq = new sql.Request(transaction);
                    findReelReq.input('ProjectId', sql.BigInt, resolvedProjectId);
                    findReelReq.input('ReelName', sql.NVarChar(100), reelName);
                    const findReelRes = await findReelReq.query(`
                        SELECT r.ReelId, seq.SequenceId
                        FROM ReelMaster r
                        JOIN SequenceMaster seq ON seq.ReelId = r.ReelId
                        WHERE r.ProjectId = @ProjectId AND r.ReelName = @ReelName
                    `);

                    if (findReelRes.recordset && findReelRes.recordset.length > 0 && findReelRes.recordset[0].SequenceId) {
                        const targetSeqId = findReelRes.recordset[0].SequenceId;
                        const conflictCheckReq = new sql.Request(transaction);
                        conflictCheckReq.input('TargetSequenceId', sql.BigInt, targetSeqId);
                        conflictCheckReq.input('ShotCode', sql.NVarChar(255), newShotCode);
                        conflictCheckReq.input('CurrentShotId', sql.BigInt, shotId);
                        const conflictRes = await conflictCheckReq.query(`
                            SELECT s.ShotId, s.SequenceId, s.ShotCode, seq.SequenceCode, r.ReelName, r.ProjectId
                            FROM ShotMaster s WITH (UPDLOCK, HOLDLOCK)
                            INNER JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
                            INNER JOIN ReelMaster r ON seq.ReelId = r.ReelId
                            WHERE s.SequenceId = @TargetSequenceId
                              AND s.ShotCode = @ShotCode
                              AND s.ShotId != @CurrentShotId
                        `);
                        if (conflictRes.recordset && conflictRes.recordset.length > 0) {
                            const err = new Error(
                                `Reel/Sequence conflict in Project "${resolvedProjectCode}": Shot "${newShotCode}" already exists ` +
                                `in target Reel/Sequence "${reelName}" [${formatShotConflictDetails(conflictRes.recordset)}]. Update halted.`
                            );
                            err.statusCode = 400;
                            throw err;
                        }

                        const updateShotSeqReq = new sql.Request(transaction);
                        updateShotSeqReq.input('ShotId', sql.BigInt, shotId);
                        updateShotSeqReq.input('SequenceId', sql.BigInt, targetSeqId);
                        await updateShotSeqReq.query(`
                            UPDATE ShotMaster
                            SET SequenceId = @SequenceId
                            WHERE ShotId = @ShotId
                        `);
                    } else if (isEpisodeExplicitlyChanged) {
                        const err = new Error(
                            `Target Reel/Sequence "${reelName}" does not exist in Project "${resolvedProjectCode}". ` +
                            `Automatic creation of Reel/Sequence records without explicit approval is not permitted.`
                        );
                        err.statusCode = 400;
                        throw err;
                    }
                    // If Episode was NOT explicitly modified (e.g. existing row edit with legacy mislinked shot),
                    // allow row updates (bids, notes, frame ranges) to succeed without throwing an unapproved reel creation error.
                }
            }
        }

        // 7. Synchronize TaskMaster with strict safety gates and NO auto-creation (Checks 2, 3, 6, 8)
        const synchronizedTasks = [];
        const warnings = [];
        if (shotId) {
            // Read-only query to WorkflowStageMaster — NO AUTO-CREATION (Check 7)
            const stageMap = {};
            const stagesRes = await transaction.request().query(`SELECT StageId, StageName FROM WorkflowStageMaster`);
            for (const s of stagesRes.recordset) {
                stageMap[s.StageName.trim().toUpperCase()] = Number(s.StageId);
            }

            const deptBids = [
                { stageId: stageMap['ROTO'], name: 'Roto', bid: rotoBid },
                { stageId: stageMap['PAINT'], name: 'Paint', bid: paintBid },
                { stageId: stageMap['COMP'], name: 'Comp', bid: compBid },
                { stageId: stageMap['CG'], name: 'CG', bid: cgBid }
            ];

            for (const item of deptBids) {
                if (!item.stageId) continue;

                const estimatedBid = item.bid;
                const newEstimatedHours = estimatedBid * 8;

                // Query existing tasks and detect multiple active records (Check 3)
                const taskCheckReq = new sql.Request(transaction);
                taskCheckReq.input('ShotId', sql.BigInt, shotId);
                taskCheckReq.input('StageId', sql.BigInt, item.stageId);
                const taskCheckRes = await taskCheckReq.query(`
                    SELECT
                        t.TaskID, t.TaskCode, t.TaskName, t.EstimatedHours, t.StatusID,
                        COALESCE((SELECT COUNT(*) FROM TaskAssignment WHERE TaskID = t.TaskID), 0) AS assignmentCount,
                        COALESCE((SELECT SUM(TargetHours) FROM TaskAssignment WHERE TaskID = t.TaskID), 0) AS totalAssignedTargetHours,
                        COALESCE((SELECT SUM(CASE WHEN StatusID != 4 THEN TargetHours ELSE 0 END) FROM TaskAssignment WHERE TaskID = t.TaskID), 0) AS activeAssignedTargetHours,
                        COALESCE((SELECT COUNT(*) FROM TimeLog WHERE TaskID = t.TaskID), 0) AS timeLogCount,
                        COALESCE((SELECT SUM(HoursWorked) FROM TimeLog WHERE TaskID = t.TaskID), 0) AS totalLoggedHours
                    FROM TaskMaster t WITH (UPDLOCK, HOLDLOCK)
                    WHERE t.ShotID = @ShotId
                      AND t.WorkflowStageID = @StageId
                      AND t.IsActive = 1
                      AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
                `);

                if (taskCheckRes.recordset && taskCheckRes.recordset.length > 1) {
                    const err = new Error(
                        `Integrity violation: Found ${taskCheckRes.recordset.length} active TaskMaster records for ShotID ${shotId} ` +
                        `and Stage "${item.name}". Multiple active tasks detected; update halted.`
                    );
                    err.statusCode = 400;
                    throw err;
                }

                let taskId;
                const { taskName, description: safeDescription } = buildTaskFieldValues(newShotCode, item.name, description);

                if (taskCheckRes.recordset && taskCheckRes.recordset.length === 1) {
                    const existingTask = taskCheckRes.recordset[0];
                    taskId = existingTask.TaskID;
                    const resolvedTaskCode = (newShotCode !== oldShotCode || !existingTask.TaskCode)
                        ? await resolveUniqueTaskCode(transaction, shotId, newShotCode, item.name, taskId)
                        : existingTask.TaskCode;
                    const currentEstHours = Number(existingTask.EstimatedHours) || 0;
                    const isModified = Math.abs(newEstimatedHours - currentEstHours) > 0.001;
                    const isReduction = newEstimatedHours < (currentEstHours - 0.001);

                    if (isModified) {
                        // Estimate protection gates (Checks 6, 8)
                        if (Number(existingTask.StatusID) === 4) {
                            const err = new Error(
                                `Cannot modify EstimatedHours on Task "${existingTask.TaskCode}": Task is already Completed.`
                            );
                            err.statusCode = 400;
                            throw err;
                        }

                        // Only enforce reduction floor when EstimatedHours is actually being reduced;
                        // increasing EstimatedHours (e.g. approving additional bid after logged overruns) must be allowed.
                        if (isReduction) {
                            const loggedHours = Number(existingTask.totalLoggedHours) || 0;
                            if (existingTask.timeLogCount > 0 && (newEstimatedHours + 0.001) < loggedHours) {
                                const err = new Error(
                                    `Cannot reduce EstimatedHours (${newEstimatedHours}h) on Task "${existingTask.TaskCode}": ` +
                                    `Task has ${Number(loggedHours.toFixed(2))}h of logged production time.`
                                );
                                err.statusCode = 400;
                                throw err;
                            }

                            const activeAssignedHours = Number(existingTask.activeAssignedTargetHours) || 0;
                            if (existingTask.assignmentCount > 0 && (newEstimatedHours + 0.001) < activeAssignedHours) {
                                const err = new Error(
                                    `Cannot reduce EstimatedHours (${newEstimatedHours}h) on Task "${existingTask.TaskCode}": ` +
                                    `Task has ${Number(activeAssignedHours.toFixed(2))}h actively assigned to artists.`
                                );
                                err.statusCode = 400;
                                throw err;
                            }
                        }
                    }

                    // Update TaskMaster without modifying StatusID (Check 6)
                    const updateTaskReq = new sql.Request(transaction);
                    updateTaskReq.input('TaskId', sql.BigInt, taskId);
                    updateTaskReq.input('EstimatedHours', sql.Decimal(10, 2), newEstimatedHours);
                    updateTaskReq.input('DueDate', sql.Date, dueDate);
                    updateTaskReq.input('Description', sql.VarChar(1000), safeDescription);
                    updateTaskReq.input('TaskCode', sql.VarChar(30), resolvedTaskCode);
                    updateTaskReq.input('TaskName', sql.VarChar(200), taskName);
                    await updateTaskReq.query(`
                        UPDATE TaskMaster
                        SET EstimatedHours = @EstimatedHours,
                            DueDate = COALESCE(@DueDate, DueDate),
                            Description = COALESCE(@Description, Description),
                            TaskCode = @TaskCode,
                            TaskName = @TaskName,
                            ModifiedDate = GETDATE()
                        WHERE TaskID = @TaskId
                    `);
                    synchronizedTasks.push({ taskId, department: item.name, action: 'updated', estimatedBid, estimatedHours: newEstimatedHours });
                } else if (estimatedBid > 0) {
                    // Additional Restriction: Do NOT automatically INSERT new TaskMaster records.
                    // Skip task creation and record a clear warning that manual approval is required.
                    warnings.push(
                        `Department task "${item.name}" does not exist for shot "${newShotCode}". Automatic task creation skipped; manual batch approval is required.`
                    );
                }
            }
        }

        // 8. Fetch the updated row from database to return fresh state
        const freshRowRes = await transaction.request()
            .input('RowID', sql.BigInt, rowId)
            .query(`SELECT * FROM ImportBatchRow WHERE BatchRowID = @RowID`);
        const savedRow = freshRowRes.recordset[0];

        await transaction.commit();

        return {
            success: true,
            updatedRow: savedRow,
            shotId: shotId,
            tasksSynchronized: synchronizedTasks.length > 0,
            synchronizedTasks,
            warnings: warnings.length > 0 ? warnings : undefined
        };
    } catch (err) {
        await safeRollbackAndRethrow(transaction, err, 'updateRow');
    }
};

exports.revalidateBatch = async (batchId, { pool: externalPool = null } = {}) => {
    const pool = externalPool || (await sql.connect(config));
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
        await acquireBatchAppLock(transaction, batchId);
        const batchRes = await new sql.Request(transaction)
            .input('BatchID', sql.BigInt, batchId)
            .query(`SELECT ImportBatchID, BatchNo, ImportStatus FROM ImportBatch WITH (UPDLOCK, HOLDLOCK) WHERE ImportBatchID = @BatchID`);
        if (!batchRes.recordset || batchRes.recordset.length === 0) {
            throw createImportError(404, `ImportBatch with ID ${batchId} not found.`);
        }
        if (batchRes.recordset[0].ImportStatus === 'CANCELLED') {
            throw createImportError(409, `Cannot revalidate CANCELLED ImportBatch ${batchRes.recordset[0].BatchNo}.`);
        }

        const rowsResult = await new sql.Request(transaction)
            .input('BatchID', sql.BigInt, batchId)
            .query(`SELECT * FROM ImportBatchRow WITH (UPDLOCK, HOLDLOCK) WHERE ImportBatchID = @BatchID`);

        const rows = rowsResult.recordset || [];
        let validCount = 0;
        let invalidCount = 0;

        const shotSet = new Set();
        for (const row of rows) {
            const validation = runValidations(row);

            const duplicateKey = `${row.Project || ''}_${row.Episode || ''}_${row.ShotName || ''}`;
            if (duplicateKey !== '__') {
                if (shotSet.has(duplicateKey)) {
                    validation.status = 'INVALID';
                    validation.message += (validation.message ? ' | ' : '') + `Row ${row.RowNumber}: Duplicate Shot in Project/Reel (${row.ShotName})`;
                } else {
                    shotSet.add(duplicateKey);
                }
            }

            if (validation.status === 'VALID') validCount++;
            else invalidCount++;

            await transaction.request()
                .input('RowID', sql.BigInt, row.BatchRowID)
                .input('Status', sql.NVarChar(50), toSafeString(validation.status, 50))
                .input('Msg', sql.NVarChar, toSafeString(validation.message))
                .input('HeadIn', sql.Int, toSafeInt(row.HeadIn))
                .input('TailOut', sql.Int, toSafeInt(row.TailOut))
                .input('RotoBid', sql.Decimal(18, 2), toSafeDecimal(row.RotoBid))
                .input('PaintBid', sql.Decimal(18, 2), toSafeDecimal(row.PaintBid))
                .input('CompBid', sql.Decimal(18, 2), toSafeDecimal(row.CompBid))
                .input('CGBid', sql.Decimal(18, 2), toSafeDecimal(row.CGBid))
                .input('TotalBid', sql.Decimal(18, 2), toSafeDecimal(row.TotalBid))
                .query(`
                    UPDATE ImportBatchRow
                    SET ValidationStatus = @Status,
                        ValidationMessage = @Msg,
                        HeadIn = ISNULL(HeadIn, @HeadIn),
                        TailOut = ISNULL(TailOut, @TailOut),
                        RotoBid = @RotoBid,
                        PaintBid = @PaintBid,
                        CompBid = @CompBid,
                        CGBid = @CGBid,
                        TotalBid = @TotalBid
                    WHERE BatchRowID = @RowID
                `);
        }

        await transaction.request()
            .input('BatchID', sql.BigInt, batchId)
            .input('Valid', sql.Int, validCount)
            .input('Invalid', sql.Int, invalidCount)
            .query(`
                UPDATE ImportBatch
                SET SuccessRecords = @Valid, FailedRecords = @Invalid
                WHERE ImportBatchID = @BatchID
            `);

        await transaction.commit();

        return {
            valid: validCount,
            invalid: invalidCount
        };
    } catch (err) {
        await safeRollbackAndRethrow(transaction, err, 'revalidateBatch');
    }
};

async function getNextIdWithLock(transaction, tableName, idColumnName) {
    const req = new sql.Request(transaction);
    const result = await req.query(`
        SELECT ISNULL(MAX(${idColumnName}), 0) + 1 AS NextId
        FROM ${tableName} WITH (UPDLOCK, HOLDLOCK)
    `);
    return result.recordset[0].NextId;
}

exports.approveBatch = async (batchId, userId, { pool: externalPool = null } = {}) => {
    const pool = externalPool || (await sql.connect(config));

    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
        await acquireBatchAppLock(transaction, batchId);

        const batchReq = new sql.Request(transaction);
        batchReq.input('BatchID', sql.BigInt, batchId);
        const batchRes = await batchReq.query(`
            SELECT ImportBatchID, BatchNo, BatchName, ImportStatus, TotalRecords, SuccessRecords, FailedRecords
            FROM ImportBatch WITH (UPDLOCK, HOLDLOCK)
            WHERE ImportBatchID = @BatchID
        `);

        if (!batchRes.recordset || batchRes.recordset.length === 0) {
            throw createImportError(404, `ImportBatch with ID ${batchId} not found.`);
        }

        const batch = batchRes.recordset[0];

        if (batch.ImportStatus === 'CANCELLED') {
            throw createImportError(409, `ImportBatch ${batch.BatchNo} has been CANCELLED and cannot be approved.`);
        }
        if (batch.ImportStatus === 'APPROVED') {
            throw createImportError(400, `ImportBatch ${batch.BatchNo} is already APPROVED.`);
        }
        if (batch.ImportStatus !== 'STAGED' && batch.ImportStatus !== 'Pending') {
            throw createImportError(400, `ImportBatch ${batch.BatchNo} cannot be approved because current status is '${batch.ImportStatus}'. Expected 'STAGED'.`);
        }

        const rowsReq = new sql.Request(transaction);
        rowsReq.input('BatchID', sql.BigInt, batchId);
        const rowsRes = await rowsReq.query(`
            SELECT *
            FROM ImportBatchRow WITH (UPDLOCK, HOLDLOCK)
            WHERE ImportBatchID = @BatchID
            ORDER BY RowNumber ASC
        `);

        const allRows = rowsRes.recordset || [];
        if (allRows.length === 0) {
            throw createImportError(400, `ImportBatch ${batch.BatchNo} contains no row data.`);
        }

        const rowStats = evaluateRowSetValidation(allRows);
        if (rowStats.invalidRows > 0) {
            throw createImportError(400, `Cannot approve batch ${batch.BatchNo}: Batch contains ${rowStats.invalidRows} invalid record(s). Fix validation errors before approving.`);
        }

        for (const row of allRows) {
            const shotCode = (row.ShotName || row.ClientShotName || '').trim();
            const project = (row.Project || 'NIKAM').trim();
            const reel = (row.Episode || 'R01').trim();
            if (!shotCode || !project || !reel) {
                throw createImportError(400, `Row ${row.RowNumber} is missing required hierarchy fields (Project, Reel/Episode, or ShotName).`);
            }
        }
        const projectCodeName = (allRows[0].Project || 'NIKAM').trim();

        // 3.1 Resolve/Create ProjectMaster with UPDLOCK
        let projectId;
        const projReq = new sql.Request(transaction);
        projReq.input('ProjectCode', sql.NVarChar, projectCodeName);
        const projRes = await projReq.query(`
            SELECT ProjectId FROM ProjectMaster WITH (UPDLOCK, HOLDLOCK)
            WHERE ProjectCode = @ProjectCode OR ProjectName = @ProjectCode
        `);

        if (projRes.recordset && projRes.recordset.length > 0) {
            projectId = projRes.recordset[0].ProjectId;
        } else {
            projectId = await getNextIdWithLock(transaction, 'ProjectMaster', 'ProjectId');
            const insertProjReq = new sql.Request(transaction);
            insertProjReq.input('ProjectId', sql.BigInt, projectId);
            insertProjReq.input('ProjectCode', sql.NVarChar, projectCodeName);
            insertProjReq.input('ProjectName', sql.NVarChar, projectCodeName);
            await insertProjReq.query(`
                INSERT INTO ProjectMaster (ProjectId, ProjectCode, ProjectName)
                VALUES (@ProjectId, @ProjectCode, @ProjectName)
            `);
        }

        // 3.2 Resolve/Create ReelMaster and SequenceMaster per distinct Episode
        // Maintain a mapping: normalizedEpisode -> { reelId, sequenceId, reelName }
        const episodeMap = new Map();
        let firstReelId = null;
        let firstSequenceId = null;

        for (const row of allRows) {
            const rowEpisode = (row.Episode || row.Reel || 'R01').trim();
            const normalizedEp = rowEpisode.toUpperCase();

            if (!episodeMap.has(normalizedEp)) {
                // 3.2.1 Resolve or create ReelMaster with UPDLOCK
                let reelId;
                const reelReq = new sql.Request(transaction);
                reelReq.input('ProjectId', sql.BigInt, projectId);
                reelReq.input('ReelName', sql.NVarChar, rowEpisode);
                const reelRes = await reelReq.query(`
                    SELECT ReelId FROM ReelMaster WITH (UPDLOCK, HOLDLOCK)
                    WHERE ProjectId = @ProjectId AND ReelName = @ReelName
                `);

                if (reelRes.recordset && reelRes.recordset.length > 0) {
                    reelId = reelRes.recordset[0].ReelId;
                } else {
                    reelId = await getNextIdWithLock(transaction, 'ReelMaster', 'ReelId');
                    const insertReelReq = new sql.Request(transaction);
                    insertReelReq.input('ReelId', sql.BigInt, reelId);
                    insertReelReq.input('ProjectId', sql.BigInt, projectId);
                    insertReelReq.input('ReelName', sql.NVarChar, rowEpisode);
                    await insertReelReq.query(`
                        INSERT INTO ReelMaster (ReelId, ProjectId, ReelName)
                        VALUES (@ReelId, @ProjectId, @ReelName)
                    `);
                }

                // 3.2.2 Resolve or create SequenceMaster with UPDLOCK
                let sequenceId;
                const seqReq = new sql.Request(transaction);
                seqReq.input('ReelId', sql.BigInt, reelId);
                seqReq.input('SeqCode', sql.NVarChar, rowEpisode);
                const seqRes = await seqReq.query(`
                    SELECT SequenceId FROM SequenceMaster WITH (UPDLOCK, HOLDLOCK)
                    WHERE ReelId = @ReelId AND (SequenceCode = @SeqCode OR SequenceName = @SeqCode)
                `);

                if (seqRes.recordset && seqRes.recordset.length > 0) {
                    sequenceId = seqRes.recordset[0].SequenceId;
                } else {
                    sequenceId = await getNextIdWithLock(transaction, 'SequenceMaster', 'SequenceId');
                    const insertSeqReq = new sql.Request(transaction);
                    insertSeqReq.input('SequenceId', sql.BigInt, sequenceId);
                    insertSeqReq.input('ReelId', sql.BigInt, reelId);
                    insertSeqReq.input('SeqCode', sql.NVarChar, rowEpisode);
                    await insertSeqReq.query(`
                        INSERT INTO SequenceMaster (SequenceId, ReelId, SequenceCode, SequenceName)
                        VALUES (@SequenceId, @ReelId, @SeqCode, @SeqCode)
                    `);
                }

                episodeMap.set(normalizedEp, { reelId, sequenceId, reelName: rowEpisode });
                if (!firstReelId) firstReelId = reelId;
                if (!firstSequenceId) firstSequenceId = sequenceId;
            }
        }

        // 3.3 Resolve/Create/Update ShotMaster records mapped to each row's distinct SequenceId
        let shotsCreated = 0;
        let shotsUpdated = 0;

        for (const row of allRows) {
            const shotCode = (row.ShotName || row.ClientShotName).trim();
            const rowEpisode = (row.Episode || row.Reel || 'R01').trim();
            const mapping = episodeMap.get(rowEpisode.toUpperCase());
            const targetSequenceId = mapping ? mapping.sequenceId : firstSequenceId;

            const frameStart = (row.HeadIn !== null && row.HeadIn !== undefined && row.HeadIn !== '') ? parseInt(row.HeadIn, 10) : null;
            const frameEnd = (row.TailOut !== null && row.TailOut !== undefined && row.TailOut !== '') ? parseInt(row.TailOut, 10) : null;
            const duration = (frameStart !== null && frameEnd !== null && !isNaN(frameStart) && !isNaN(frameEnd)) ? (frameEnd - frameStart + 1) : null;
            const thumbnailPath = row.ThumbnailPath || null;

            const shotCheckReq = new sql.Request(transaction);
            shotCheckReq.input('SequenceId', sql.BigInt, targetSequenceId);
            shotCheckReq.input('ShotCode', sql.NVarChar, shotCode);
            const shotCheckRes = await shotCheckReq.query(`
                SELECT ShotId FROM ShotMaster WITH (UPDLOCK, HOLDLOCK)
                WHERE SequenceId = @SequenceId AND ShotCode = @ShotCode
            `);

            if (shotCheckRes.recordset && shotCheckRes.recordset.length > 0) {
                const existingShotId = shotCheckRes.recordset[0].ShotId;
                const updateShotReq = new sql.Request(transaction);
                updateShotReq.input('ShotId', sql.BigInt, existingShotId);
                updateShotReq.input('FrameStart', sql.Int, frameStart);
                updateShotReq.input('FrameEnd', sql.Int, frameEnd);
                updateShotReq.input('Duration', sql.Int, duration);
                updateShotReq.input('ThumbnailPath', sql.NVarChar, thumbnailPath);
                await updateShotReq.query(`
                    UPDATE ShotMaster
                    SET FrameStart = COALESCE(@FrameStart, FrameStart),
                        FrameEnd = COALESCE(@FrameEnd, FrameEnd),
                        Duration = COALESCE(@Duration, Duration),
                        ThumbnailPath = COALESCE(@ThumbnailPath, ThumbnailPath)
                    WHERE ShotId = @ShotId
                `);
                shotsUpdated++;
            } else {
                const shotId = await getNextIdWithLock(transaction, 'ShotMaster', 'ShotId');
                const insertShotReq = new sql.Request(transaction);
                insertShotReq.input('ShotId', sql.BigInt, shotId);
                insertShotReq.input('SequenceId', sql.BigInt, targetSequenceId);
                insertShotReq.input('ShotCode', sql.NVarChar, shotCode);
                insertShotReq.input('FrameStart', sql.Int, frameStart);
                insertShotReq.input('FrameEnd', sql.Int, frameEnd);
                insertShotReq.input('Duration', sql.Int, duration);
                insertShotReq.input('ThumbnailPath', sql.NVarChar, thumbnailPath);
                await insertShotReq.query(`
                    INSERT INTO ShotMaster (ShotId, SequenceId, ShotCode, FrameStart, FrameEnd, Duration, ThumbnailPath)
                    VALUES (@ShotId, @SequenceId, @ShotCode, @FrameStart, @FrameEnd, @Duration, @ThumbnailPath)
                `);
                shotsCreated++;
            }
        }

        // 3.4 Update ImportBatch status to APPROVED
        const updateBatchReq = new sql.Request(transaction);
        updateBatchReq.input('BatchID', sql.BigInt, batchId);
        updateBatchReq.input('ProjectID', sql.BigInt, projectId);
        await updateBatchReq.query(`
            UPDATE ImportBatch
            SET ImportStatus = 'APPROVED',
                ProjectID = @ProjectID,
                ModifiedDate = GETDATE()
            WHERE ImportBatchID = @BatchID
        `);

        await transaction.commit();

        return {
            success: true,
            message: 'Batch approved successfully',
            importBatchId: batchId,
            projectId: projectId,
            reelId: firstReelId,
            sequenceId: firstSequenceId,
            totalApprovedRows: allRows.length,
            totalDistinctEpisodes: episodeMap.size,
            shotsCreated: shotsCreated,
            shotsUpdated: shotsUpdated
        };

    } catch (err) {
        await safeRollbackAndRethrow(transaction, err, 'approveBatch');
    }
};

exports.createBatchTasks = async (batchId, userId, { pool: externalPool = null } = {}) => {
    const pool = externalPool || (await sql.connect(config));

    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
        await acquireBatchAppLock(transaction, batchId);

        // 1. Fetch & Lock Batch inside transaction (prevents concurrent cancel vs create-tasks)
        const batchReq = new sql.Request(transaction);
        batchReq.input('BatchID', sql.BigInt, batchId);
        const batchRes = await batchReq.query(`
            SELECT ImportBatchID, BatchNo, BatchName, ProjectID, ImportStatus, TotalRecords
            FROM ImportBatch WITH (UPDLOCK, HOLDLOCK)
            WHERE ImportBatchID = @BatchID
        `);

        if (!batchRes.recordset || batchRes.recordset.length === 0) {
            throw createImportError(404, `ImportBatch with ID ${batchId} not found.`);
        }

        const batch = batchRes.recordset[0];
        if (batch.ImportStatus === 'CANCELLED') {
            throw createImportError(409, `ImportBatch ${batch.BatchNo} has been CANCELLED and cannot be used to create tasks.`);
        }
        if (batch.ImportStatus !== 'APPROVED') {
            throw createImportError(400, `ImportBatch ${batch.BatchNo} must be APPROVED before generating tasks. Current status: '${batch.ImportStatus}'.`);
        }

        // 2. Fetch rows inside locked transaction
        const rowsReq = new sql.Request(transaction);
        rowsReq.input('BatchID', sql.BigInt, batchId);
        const rowsRes = await rowsReq.query(`
            SELECT *
            FROM ImportBatchRow WITH (UPDLOCK, HOLDLOCK)
            WHERE ImportBatchID = @BatchID
            ORDER BY RowNumber ASC
        `);

        const rows = rowsRes.recordset || [];
        if (rows.length === 0) {
            throw createImportError(400, `ImportBatch ${batch.BatchNo} contains no rows.`);
        }

        // 3. Resolve Workflow Stages dynamically from WorkflowStageMaster
        const stageNames = ['Roto', 'Paint', 'Comp', 'CG'];
        const stageMap = {};

        const existingStagesRes = await new sql.Request(transaction).query(`SELECT StageId, StageName FROM WorkflowStageMaster`);
        for (const r of existingStagesRes.recordset) {
            stageMap[r.StageName.trim().toUpperCase()] = Number(r.StageId);
        }

        for (const name of stageNames) {
            if (!stageMap[name.toUpperCase()]) {
                const insRes = await new sql.Request(transaction)
                    .input('Name', sql.NVarChar, name)
                    .query(`
                        INSERT INTO WorkflowStageMaster (StageName)
                        OUTPUT INSERTED.StageId
                        VALUES (@Name)
                    `);
                stageMap[name.toUpperCase()] = Number(insRes.recordset[0].StageId);
            }
        }
        let tasksCreated = 0;
        let tasksUpdated = 0;
        let skippedDepartments = 0;

        const deptCounts = {
            Roto: 0,
            Paint: 0,
            Comp: 0,
            CG: 0
        };

        for (const row of rows) {
            const shotCode = (row.ShotName || row.ClientShotName || '').trim();
            if (!shotCode) continue;

            // Resolve ShotID strictly via Project -> Reel/Sequence -> ShotCode hierarchy
            let batchProjectId = batch.ProjectID || null;
            if (!batchProjectId && row.Project) {
                const projLookupReq = new sql.Request(transaction);
                projLookupReq.input('ProjectVal', sql.NVarChar(255), String(row.Project).trim());
                const projLookupRes = await projLookupReq.query(`
                    SELECT TOP 1 ProjectId
                    FROM ProjectMaster
                    WHERE ProjectCode = @ProjectVal OR ProjectName = @ProjectVal
                `);
                if (projLookupRes.recordset && projLookupRes.recordset.length > 0) {
                    batchProjectId = projLookupRes.recordset[0].ProjectId;
                }
            }

            if (!batchProjectId) {
                throw new Error(
                    `Row ${row.RowNumber}: Unable to resolve Project "${row.Project || ''}" in ProjectMaster for Shot "${shotCode}".`
                );
            }

            const effectiveEpisode = (row.Episode || row.Reel || 'R01').trim();
            const shotMatches = await findShotsByBusinessKey(transaction, batchProjectId, effectiveEpisode, shotCode);

            if (shotMatches.length > 1) {
                throw new Error(
                    `Row ${row.RowNumber}: Ambiguous shot match for "${shotCode}" in Reel/Sequence "${effectiveEpisode}": ` +
                    `${formatShotConflictDetails(shotMatches)}. Task creation halted.`
                );
            }

            if (shotMatches.length === 0) {
                console.warn(`[createBatchTasks] ShotCode '${shotCode}' (ProjectId=${batchProjectId}, Episode='${effectiveEpisode}') not found in ShotMaster. Skipping.`);
                continue;
            }

            const shotId = shotMatches[0].ShotId;
            const description = (row.SOW || row.VFXWorkDescription || row.Notes || '').trim();
            const dueDate = row.ETA ? new Date(row.ETA) : null;

            // Department bids array mapped dynamically to WorkflowStageIDs
            const deptBids = [
                { stageId: stageMap['ROTO'], name: 'Roto', bid: Number(row.RotoBid) || 0 },
                { stageId: stageMap['PAINT'], name: 'Paint', bid: Number(row.PaintBid) || 0 },
                { stageId: stageMap['COMP'], name: 'Comp', bid: Number(row.CompBid) || 0 },
                { stageId: stageMap['CG'], name: 'CG', bid: Number(row.CGBid) || 0 },
            ];


            for (const item of deptBids) {
                if (item.bid <= 0) {
                    skippedDepartments++;
                    continue;
                }

                deptCounts[item.name]++;
                const { taskName, description: safeDescription } = buildTaskFieldValues(shotCode, item.name, description);

                // Check if task exists for (ShotID, WorkflowStageID)
                const taskCheckReq = new sql.Request(transaction);
                taskCheckReq.input('ShotID', sql.BigInt, shotId);
                taskCheckReq.input('StageID', sql.BigInt, item.stageId);
                const taskCheckRes = await taskCheckReq.query(`
                    SELECT TaskID, TaskCode FROM TaskMaster WITH (UPDLOCK, HOLDLOCK)
                    WHERE ShotID = @ShotID AND WorkflowStageID = @StageID
                `);

                const estimatedHours = item.bid * 8;

                if (taskCheckRes.recordset && taskCheckRes.recordset.length > 0) {
                    // Idempotent Update (preserves existing TaskCode)
                    const existingTaskId = taskCheckRes.recordset[0].TaskID;
                    const updateTaskReq = new sql.Request(transaction);
                    updateTaskReq.input('TaskID', sql.BigInt, existingTaskId);
                    updateTaskReq.input('EstimatedHours', sql.Decimal(10, 2), estimatedHours);
                    updateTaskReq.input('TaskName', sql.VarChar(200), taskName);
                    updateTaskReq.input('Description', sql.VarChar(1000), safeDescription);
                    updateTaskReq.input('DueDate', sql.Date, dueDate);
                    updateTaskReq.input('ModifiedBy', sql.BigInt, userId || null);

                    await updateTaskReq.query(`
                        UPDATE TaskMaster
                        SET EstimatedHours = @EstimatedHours,
                            TaskName = @TaskName,
                            Description = COALESCE(@Description, Description),
                            DueDate = COALESCE(@DueDate, DueDate),
                            ModifiedBy = @ModifiedBy,
                            ModifiedDate = GETDATE()
                        WHERE TaskID = @TaskID
                    `);

                    await new sql.Request(transaction)
                        .input('ImportBatchID', sql.BigInt, batchId)
                        .input('RowNumber', sql.Int, row.RowNumber)
                        .input('EntityCode', sql.VarChar(100), item.name)
                        .input('EntityName', sql.VarChar(255), taskCheckRes.recordset[0].TaskCode || taskName)
                        .input('ImportedRecordID', sql.BigInt, existingTaskId)
                        .query(`
                            IF NOT EXISTS (
                                SELECT 1 FROM ImportBatchDetail
                                WHERE ImportBatchID = @ImportBatchID AND EntityType = 'TASK' AND ImportedRecordID = @ImportedRecordID
                            )
                            INSERT INTO ImportBatchDetail (
                                ImportBatchID, RowNumber, EntityType, EntityCode, EntityName,
                                ValidationStatus, ImportedRecordID, ImportedOn, Remarks, CreatedDate
                            ) VALUES (
                                @ImportBatchID, @RowNumber, 'TASK', @EntityCode, @EntityName,
                                'VALID', @ImportedRecordID, GETDATE(), 'UPDATED', GETDATE()
                            )
                        `);
                    tasksUpdated++;
                } else {
                    // Insert New Task (TaskID is IDENTITY column) with guaranteed-unique TaskCode
                    const uniqueTaskCode = await resolveUniqueTaskCode(transaction, shotId, shotCode, item.name);
                    const insertTaskReq = new sql.Request(transaction);
                    insertTaskReq.input('ShotID', sql.BigInt, shotId);
                    insertTaskReq.input('TaskCode', sql.VarChar(30), uniqueTaskCode);
                    insertTaskReq.input('TaskName', sql.VarChar(200), taskName);
                    insertTaskReq.input('WorkflowStageID', sql.BigInt, item.stageId);
                    insertTaskReq.input('EstimatedHours', sql.Decimal(10, 2), estimatedHours);
                    insertTaskReq.input('DueDate', sql.Date, dueDate);
                    insertTaskReq.input('Description', sql.VarChar(1000), safeDescription);
                    insertTaskReq.input('CreatedBy', sql.BigInt, userId || null);

                    const insTaskRes = await insertTaskReq.query(`
                        INSERT INTO TaskMaster (
                            ShotID, TaskCode, TaskName, WorkflowStageID,
                            EstimatedHours, DueDate, Description, IsActive, IsDeleted, CreatedBy, CreatedDate
                        )
                        OUTPUT INSERTED.TaskID
                        VALUES (
                            @ShotID, @TaskCode, @TaskName, @WorkflowStageID,
                            @EstimatedHours, @DueDate, @Description, 1, 0, @CreatedBy, GETDATE()
                        )
                    `);
                    const createdTaskId = insTaskRes.recordset[0].TaskID;

                    await new sql.Request(transaction)
                        .input('ImportBatchID', sql.BigInt, batchId)
                        .input('RowNumber', sql.Int, row.RowNumber)
                        .input('EntityCode', sql.VarChar(100), item.name)
                        .input('EntityName', sql.VarChar(255), uniqueTaskCode)
                        .input('ImportedRecordID', sql.BigInt, createdTaskId)
                        .query(`
                            INSERT INTO ImportBatchDetail (
                                ImportBatchID, RowNumber, EntityType, EntityCode, EntityName,
                                ValidationStatus, ImportedRecordID, ImportedOn, Remarks, CreatedDate
                            ) VALUES (
                                @ImportBatchID, @RowNumber, 'TASK', @EntityCode, @EntityName,
                                'VALID', @ImportedRecordID, GETDATE(), 'CREATED', GETDATE()
                            )
                        `);
                    tasksCreated++;
                }

            }
        }

        await transaction.commit();

        return {
            success: true,
            message: 'Production tasks generated successfully',
            importBatchId: batchId,
            totalShots: rows.length,
            tasksToCreate: tasksCreated + tasksUpdated,
            tasksCreated: tasksCreated,
            tasksUpdated: tasksUpdated,
            skippedDepartments: skippedDepartments,
            departmentBreakdown: deptCounts
        };

    } catch (err) {
        await safeRollbackAndRethrow(transaction, err, 'createBatchTasks');
    }
};

exports.getBatchCancellationPreview = async (batchId, { pool: externalPool = null } = {}) => {
    const pool = externalPool || (await sql.connect(config));
    const ctx = await buildBatchClassificationContext(pool);
    const batch = ctx.batches.find((b) => Number(b.ImportBatchID) === Number(batchId));
    if (!batch) {
        throw createImportError(404, `ImportBatch with ID ${batchId} not found.`);
    }
    const cls = classifySingleBatch(batch, ctx, true);
    return {
        importBatchId: Number(batch.ImportBatchID),
        batchNo: batch.BatchNo,
        fileName: batch.BatchName || batch.SourceFileName,
        importStatus: batch.ImportStatus,
        effectiveStatus: cls.effectiveStatus,
        totalRows: cls.totalRows,
        validRows: cls.validRows,
        invalidRows: cls.invalidRows,
        expectedTaskCount: cls.expectedTaskCount,
        createdTaskCount: cls.createdTaskCount,
        uncreatedTaskCount: cls.uncreatedTaskCount,
        isCancellable: cls.isCancellable,
        requiresManualReview: cls.requiresManualReview,
        ownershipMode: cls.ownershipMode,
        ownershipReason: cls.ownershipReason,
        blockReason: cls.blockReason,
        cancellationAudit: cls.cancellationAudit,
        linkedTasks: cls.linkedTasks
    };
};

exports.cancelBatch = async (batchId, { userId, reason, ipAddress = null, machineName = null, pool: externalPool = null } = {}) => {
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) {
        throw createImportError(400, 'Cancellation reason is mandatory.');
    }
    if (cleanReason.length > 900) {
        throw createImportError(400, 'Cancellation reason cannot exceed 900 characters.');
    }

    const pool = externalPool || (await sql.connect(config));
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
        await acquireBatchAppLock(transaction, batchId);

        // Lock target batch inside transaction to prevent concurrent create-tasks / approve
        const lockBatchRes = await new sql.Request(transaction)
            .input('BatchID', sql.BigInt, batchId)
            .query(`SELECT * FROM ImportBatch WITH (UPDLOCK, HOLDLOCK) WHERE ImportBatchID = @BatchID`);

        if (!lockBatchRes.recordset || lockBatchRes.recordset.length === 0) {
            throw createImportError(404, `ImportBatch with ID ${batchId} not found.`);
        }
        const lockedBatch = lockBatchRes.recordset[0];

        // Build full authoritative classification inside the locked transaction
        const ctx = await buildBatchClassificationContext(transaction);
        const cls = classifySingleBatch(lockedBatch, ctx, true);

        // Idempotency: if already CANCELLED, preserve existing audit/history and return safely
        if (String(lockedBatch.ImportStatus || '').toUpperCase() === 'CANCELLED') {
            await transaction.commit();
            return {
                success: true,
                alreadyCancelled: true,
                message: `Import batch ${lockedBatch.BatchNo} is already CANCELLED.`,
                data: {
                    importBatchId: Number(lockedBatch.ImportBatchID),
                    batchNo: lockedBatch.BatchNo,
                    fileName: lockedBatch.BatchName || lockedBatch.SourceFileName,
                    importStatus: lockedBatch.ImportStatus,
                    effectiveStatus: 'CANCELLED',
                    totalRows: cls.totalRows,
                    validRows: cls.validRows,
                    invalidRows: cls.invalidRows,
                    createdTaskCount: 0,
                    uncreatedTaskCount: cls.uncreatedTaskCount,
                    cancellationAudit: cls.cancellationAudit
                }
            };
        }

        // Strict block if production tasks exist, partial, or ambiguous historical ownership (NEEDS_REVIEW)
        if (!cls.isCancellable) {
            throw createImportError(409, cls.blockReason || 'Import batch cannot be cancelled automatically.', {
                effectiveStatus: cls.effectiveStatus,
                createdTaskCount: cls.createdTaskCount,
                expectedTaskCount: cls.expectedTaskCount,
                uncreatedTaskCount: cls.uncreatedTaskCount,
                ownershipMode: cls.ownershipMode,
                ownershipReason: cls.ownershipReason,
                linkedTasks: cls.linkedTasks
            });
        }

        const oldValueJson = JSON.stringify({
            ImportStatus: lockedBatch.ImportStatus,
            EffectiveStatus: cls.effectiveStatus,
            IsActive: lockedBatch.IsActive,
            ProjectID: lockedBatch.ProjectID,
            TotalRecords: cls.totalRows,
            SuccessRecords: cls.validRows,
            FailedRecords: cls.invalidRows
        });

        const newValueJson = JSON.stringify({
            ImportStatus: 'CANCELLED',
            EffectiveStatus: 'CANCELLED',
            IsActive: 0,
            PreviousEffectiveStatus: cls.effectiveStatus,
            CreatedTaskCount: 0,
            CancelledBy: userId,
            Reason: cleanReason
        });

        const combinedRemarks = lockedBatch.Remarks
            ? `${lockedBatch.Remarks} | CANCELLED: ${cleanReason}`.slice(0, 1000)
            : cleanReason.slice(0, 1000);

        await new sql.Request(transaction)
            .input('BatchID', sql.BigInt, batchId)
            .input('Remarks', sql.VarChar(1000), combinedRemarks)
            .query(`
                UPDATE ImportBatch
                SET ImportStatus = 'CANCELLED',
                    IsActive = 0,
                    ModifiedDate = GETDATE(),
                    Remarks = @Remarks
                WHERE ImportBatchID = @BatchID
            `);

        await new sql.Request(transaction)
            .input('TableName', sql.VarChar(200), 'ImportBatch')
            .input('RecordID', sql.BigInt, batchId)
            .input('ActionType', sql.VarChar(20), 'CANCEL_IMPORT')
            .input('OldValue', sql.VarChar(sql.MAX), oldValueJson)
            .input('NewValue', sql.VarChar(sql.MAX), newValueJson)
            .input('ChangedBy', sql.BigInt, userId || null)
            .input('IPAddress', sql.VarChar(100), ipAddress ? String(ipAddress).slice(0, 100) : null)
            .input('MachineName', sql.VarChar(200), machineName ? String(machineName).slice(0, 200) : null)
            .input('Remarks', sql.VarChar(1000), cleanReason.slice(0, 1000))
            .query(`
                INSERT INTO AuditLog (
                    TableName, RecordID, ActionType, OldValue, NewValue,
                    ChangedBy, ChangedDate, IPAddress, MachineName, Remarks
                ) VALUES (
                    @TableName, @RecordID, @ActionType, @OldValue, @NewValue,
                    @ChangedBy, GETDATE(), @IPAddress, @MachineName, @Remarks
                )
            `);

        const freshUserRes = await new sql.Request(transaction)
            .input('UID', sql.BigInt, userId || 0)
            .query(`SELECT FullName FROM UserMaster WHERE UserId = @UID`);
        const cancelledByName = freshUserRes.recordset?.[0]?.FullName || `User #${userId}`;

        await transaction.commit();

        return {
            success: true,
            alreadyCancelled: false,
            message: `Import batch ${lockedBatch.BatchNo} cancelled safely.`,
            data: {
                importBatchId: Number(lockedBatch.ImportBatchID),
                batchNo: lockedBatch.BatchNo,
                fileName: lockedBatch.BatchName || lockedBatch.SourceFileName,
                importStatus: 'CANCELLED',
                effectiveStatus: 'CANCELLED',
                totalRows: cls.totalRows,
                validRows: cls.validRows,
                invalidRows: cls.invalidRows,
                createdTaskCount: 0,
                uncreatedTaskCount: cls.uncreatedTaskCount,
                cancellationAudit: {
                    cancelledBy: userId ? Number(userId) : null,
                    cancelledByName,
                    cancelledAt: new Date().toISOString(),
                    reason: cleanReason
                }
            }
        };
    } catch (err) {
        await safeRollbackAndRethrow(transaction, err, 'cancelBatch');
    }
};

exports.getBatchSummary = async (batchId, { pool: externalPool = null } = {}) => {
    const pool = externalPool || (await sql.connect(config));

    const batchRes = await pool.request()
        .input('BatchID', sql.BigInt, batchId)
        .query(`SELECT * FROM ImportBatch WHERE ImportBatchID = @BatchID`);
    if (!batchRes.recordset || batchRes.recordset.length === 0) {
        throw new Error(`ImportBatch ${batchId} not found.`);
    }
    const batch = batchRes.recordset[0];

    const rowsRes = await pool.request()
        .input('BatchID', sql.BigInt, batchId)
        .query(`SELECT * FROM ImportBatchRow WHERE ImportBatchID = @BatchID`);
    const rows = rowsRes.recordset || [];

    const projectName = (rows[0]?.Project || batch.BatchName || '').trim();
    const reelsSet = new Set();
    const shotsSet = new Set();

    let rotoHours = 0;
    let paintHours = 0;
    let compHours = 0;
    let cgHours = 0;
    let totalHours = 0;

    let minEta = null;
    let maxEta = null;

    rows.forEach(r => {
        const reel = (r.Episode || r.Batch || '').trim();
        if (reel) reelsSet.add(reel);

        const shot = (r.ShotName || r.ClientShotName || '').trim();
        if (shot) shotsSet.add(shot);

        const roto = Number(r.RotoBid) || 0;
        const paint = Number(r.PaintBid) || 0;
        const comp = Number(r.CompBid) || 0;
        const cg = Number(r.CGBid) || 0;
        const total = Number(r.TotalBid) || (roto + paint + comp + cg);

        rotoHours += roto;
        paintHours += paint;
        compHours += comp;
        cgHours += cg;
        totalHours += total;

        if (r.ETA) {
            const d = new Date(r.ETA);
            if (!isNaN(d.getTime())) {
                const dateStr = d.toISOString().slice(0, 10);
                if (!minEta || dateStr < minEta) minEta = dateStr;
                if (!maxEta || dateStr > maxEta) maxEta = dateStr;
            }
        }
    });


    return {
        importBatchId: Number(batchId),
        batchNo: batch.BatchNo,
        batchName: batch.BatchName,
        importStatus: batch.ImportStatus,
        projectId: batch.ProjectID ? Number(batch.ProjectID) : null,
        projectName: projectName,
        reels: Array.from(reelsSet),
        totalShots: shotsSet.size || rows.length,
        rotoHours: Math.round(rotoHours * 100) / 100,
        paintHours: Math.round(paintHours * 100) / 100,
        compHours: Math.round(compHours * 100) / 100,
        cgHours: Math.round(cgHours * 100) / 100,
        totalHours: Math.round(totalHours * 100) / 100,
        earliestETA: minEta,
        latestETA: maxEta
    };
};

exports.parseDate = parseDate;
exports.isValidCalendarDate = isValidCalendarDate;
exports.toSafeDecimal = toSafeDecimal;
exports.toSafeInt = toSafeInt;
exports.buildTaskFieldValues = buildTaskFieldValues;
exports.evaluateRowSetValidation = evaluateRowSetValidation;

