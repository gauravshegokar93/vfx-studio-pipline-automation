const { sql, config } = require('../config/db');
const { resolveEffectiveTaskStatusId, effectiveTaskStatusIdSql, TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL, syncTaskMasterStatusInTx } = require('../utils/taskStatusHelper');
const { logTaskHistory, createNotification } = require('../utils/historyHelper');

const EFF_TASK_STATUS_TA = effectiveTaskStatusIdSql('t', 'ta');
const IST_OFFSET_MS = 330 * 60 * 1000;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatYmd(d) {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function resolveClientWorkflowDateRange({ dateRange, startDate, endDate } = {}) {
  if (!dateRange || dateRange === 'all') {
    return { hasDateFilter: false, startDT: null, endDT: null };
  }
  const nowIst = new Date(Date.now() + IST_OFFSET_MS);
  const y = nowIst.getUTCFullYear();
  const m = nowIst.getUTCMonth();
  const dom = nowIst.getUTCDate();
  const dow = nowIst.getUTCDay();

  let startYmd = null;
  let endYmd = null;
  if (dateRange === 'today') {
    startYmd = formatYmd(nowIst);
    endYmd = startYmd;
  } else if (dateRange === 'this_week') {
    const monOff = dow === 0 ? -6 : 1 - dow;
    startYmd = formatYmd(new Date(Date.UTC(y, m, dom + monOff)));
    endYmd = formatYmd(new Date(Date.UTC(y, m, dom + monOff + 6)));
  } else if (dateRange === 'this_month') {
    startYmd = formatYmd(new Date(Date.UTC(y, m, 1)));
    endYmd = formatYmd(new Date(Date.UTC(y, m + 1, 0)));
  } else if (dateRange === 'custom' && startDate && endDate) {
    const re = /^\d{4}-\d{2}-\d{2}$/;
    const s = String(startDate).trim().slice(0, 10);
    const e = String(endDate).trim().slice(0, 10);
    if (re.test(s) && re.test(e)) {
      startYmd = s <= e ? s : e;
      endYmd = s <= e ? e : s;
    }
  }
  if (!startYmd || !endYmd) {
    return { hasDateFilter: false, startDT: null, endDT: null };
  }
  return {
    hasDateFilter: true,
    startDT: `${startYmd} 00:00:00.000`,
    endDT: `${endYmd} 23:59:59.997`
  };
}

function createAppError(statusCode, code, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

/**
 * Verifies authenticated user is an active Super Admin directly against UserMaster & RoleMaster.
 */
async function assertStrictSuperAdmin(reqUser) {
  if (!reqUser || !reqUser.userId) {
    throw createAppError(401, 'UNAUTHORIZED', 'Authentication required.');
  }
  if (reqUser.roleName !== 'Super Admin') {
    throw createAppError(403, 'FORBIDDEN', 'Only Super Admin is authorized to access client delivery and approval workflows.');
  }
  const pool = await sql.connect(config);
  const res = await pool.request()
    .input('UserId', sql.BigInt, parseInt(reqUser.userId, 10))
    .query(`
      SELECT TOP 1 u.UserId, u.IsActive, r.RoleName
      FROM UserMaster u
      INNER JOIN RoleMaster r ON u.RoleId = r.RoleId
      WHERE u.UserId = @UserId
    `);
  const row = res.recordset?.[0];
  if (!row || !Boolean(row.IsActive) || row.RoleName !== 'Super Admin') {
    throw createAppError(403, 'FORBIDDEN', 'Active Super Admin account required.');
  }
  return Number(row.UserId);
}

function incrementVersionLabel(latestVersion) {
  if (!latestVersion) return 'v001';
  const match = String(latestVersion).trim().match(/^(.*?)(\d+)$/);
  if (!match) return `${latestVersion}_v2`;
  const prefix = match[1];
  const digits = match[2];
  const nextNum = parseInt(digits, 10) + 1;
  return `${prefix}${String(nextNum).padStart(digits.length, '0')}`;
}

async function hasClientSubmissionSchema(pool) {
  const res = await pool.request().query(`
    SELECT CASE WHEN OBJECT_ID('dbo.ShotClientSubmission', 'U') IS NOT NULL THEN 1 ELSE 0 END AS existsFlag
  `);
  return Boolean(res.recordset?.[0]?.existsFlag);
}

// =========================
// 1. CLIENT MANAGEMENT CRUD
// =========================

async function listClients({ q, status } = {}) {
  const pool = await sql.connect(config);
  const hasSchema = await hasClientSubmissionSchema(pool);
  const req = pool.request();

  const where = [];
  if (q && String(q).trim()) {
    req.input('Q', sql.NVarChar(220), `%${String(q).trim()}%`);
    where.push(`(c.ClientName LIKE @Q OR ISNULL(c.ContactPerson, '') LIKE @Q OR ISNULL(c.Email, '') LIKE @Q)`);
  }
  if (status === 'active') {
    where.push('ISNULL(c.IsActive, 1) = 1');
  } else if (status === 'inactive') {
    where.push('ISNULL(c.IsActive, 1) = 0');
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const subJoinSql = hasSchema
    ? `
      LEFT JOIN (
        SELECT
          ClientID,
          COUNT(*) AS TotalSubmissions,
          COUNT(DISTINCT ShotID) AS SentShots,
          SUM(CASE WHEN ClientStatus IN ('SENT', 'REVIEW_PENDING', 'ARTIST_RESUBMITTED', 'LEAD_ACCEPTED') THEN 1 ELSE 0 END) AS PendingCount,
          SUM(CASE WHEN ClientStatus = 'APPROVED' THEN 1 ELSE 0 END) AS ApprovedCount,
          SUM(CASE WHEN ClientStatus = 'CLIENT_REVISION' THEN 1 ELSE 0 END) AS RevisionCount
        FROM ShotClientSubmission
        WHERE ISNULL(IsDeleted, 0) = 0
        GROUP BY ClientID
      ) sub ON sub.ClientID = c.ClientId
    `
    : '';

  const subColsSql = hasSchema
    ? `
      ISNULL(sub.TotalSubmissions, 0) AS totalSubmissions,
      ISNULL(sub.SentShots, 0) AS sentShots,
      ISNULL(sub.PendingCount, 0) AS pendingCount,
      ISNULL(sub.ApprovedCount, 0) AS approvedCount,
      ISNULL(sub.RevisionCount, 0) AS revisionCount
    `
    : `
      0 AS totalSubmissions,
      0 AS sentShots,
      0 AS pendingCount,
      0 AS approvedCount,
      0 AS revisionCount
    `;

  const [clientsRes, projectsRes] = await Promise.all([
    req.query(`
      SELECT
        c.ClientId AS clientId,
        c.ClientName AS clientName,
        c.ContactPerson AS contactPerson,
        c.Email AS email,
        c.Phone AS phone,
        c.Remarks AS remarks,
        ISNULL(c.IsActive, 1) AS isActive,
        c.CreatedBy AS createdBy,
        c.CreatedAt AS createdAt,
        c.UpdatedAt AS updatedAt,
        (SELECT COUNT(*) FROM ProjectMaster p WHERE p.ClientId = c.ClientId) AS projectCount,
        ${subColsSql}
      FROM ClientMaster c
      ${subJoinSql}
      ${whereSql}
      ORDER BY ISNULL(c.IsActive, 1) DESC, c.ClientName ASC
    `),
    pool.request().query(`
      SELECT
        p.ProjectId AS projectId,
        p.ProjectCode AS projectCode,
        p.ProjectName AS projectName,
        p.ClientId AS clientId,
        c.ClientName AS clientName
      FROM ProjectMaster p
      LEFT JOIN ClientMaster c ON p.ClientId = c.ClientId
      ORDER BY p.ProjectName ASC
    `)
  ]);

  const projectsByClient = new Map();
  const allProjects = (projectsRes.recordset || []).map((p) => ({
    projectId: Number(p.projectId),
    projectCode: p.projectCode,
    projectName: p.projectName,
    clientId: p.clientId ? Number(p.clientId) : null,
    clientName: p.clientName || null
  }));

  allProjects.forEach((p) => {
    if (p.clientId) {
      if (!projectsByClient.has(p.clientId)) projectsByClient.set(p.clientId, []);
      projectsByClient.get(p.clientId).push({
        projectId: p.projectId,
        projectCode: p.projectCode,
        projectName: p.projectName
      });
    }
  });

  const clients = (clientsRes.recordset || []).map((row) => {
    const cid = Number(row.clientId);
    return {
      clientId: cid,
      clientName: row.clientName,
      contactPerson: row.contactPerson || '',
      email: row.email || '',
      phone: row.phone || '',
      remarks: row.remarks || '',
      isActive: Boolean(row.isActive),
      createdBy: row.createdBy ? Number(row.createdBy) : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      projectCount: Number(row.projectCount || 0),
      projects: projectsByClient.get(cid) || [],
      totalSubmissions: Number(row.totalSubmissions || 0),
      sentShots: Number(row.sentShots || 0),
      pendingCount: Number(row.pendingCount || 0),
      approvedCount: Number(row.approvedCount || 0),
      revisionCount: Number(row.revisionCount || 0)
    };
  });

  return { success: true, clients, projects: allProjects };
}

async function getClientDetails(clientId) {
  const parsedId = parseInt(clientId, 10);
  if (isNaN(parsedId) || parsedId <= 0) {
    throw createAppError(400, 'INVALID_CLIENT_ID', 'Invalid clientId parameter.');
  }
  const pool = await sql.connect(config);
  const res = await pool.request()
    .input('ClientId', sql.BigInt, parsedId)
    .query(`
      SELECT
        c.ClientId AS clientId,
        c.ClientName AS clientName,
        c.ContactPerson AS contactPerson,
        c.Email AS email,
        c.Phone AS phone,
        c.Remarks AS remarks,
        ISNULL(c.IsActive, 1) AS isActive,
        c.CreatedAt AS createdAt,
        c.UpdatedAt AS updatedAt
      FROM ClientMaster c
      WHERE c.ClientId = @ClientId
    `);
  if (!res.recordset?.[0]) {
    throw createAppError(404, 'CLIENT_NOT_FOUND', 'Client not found.');
  }

  const [projRes, histRes] = await Promise.all([
    pool.request().input('ClientId', sql.BigInt, parsedId).query(`
      SELECT ProjectId AS projectId, ProjectCode AS projectCode, ProjectName AS projectName
      FROM ProjectMaster WHERE ClientId = @ClientId ORDER BY ProjectName ASC
    `),
    listClientDeliveries({ clientId: String(parsedId) })
  ]);

  const c = res.recordset[0];
  return {
    success: true,
    client: {
      clientId: Number(c.clientId),
      clientName: c.clientName,
      contactPerson: c.contactPerson || '',
      email: c.email || '',
      phone: c.phone || '',
      remarks: c.remarks || '',
      isActive: Boolean(c.isActive),
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      projects: (projRes.recordset || []).map((p) => ({
        projectId: Number(p.projectId),
        projectCode: p.projectCode,
        projectName: p.projectName
      }))
    },
    submissions: histRes.submissions || []
  };
}

async function syncClientProjectLinksInTx(transaction, clientId, projectIds) {
  if (!Array.isArray(projectIds)) return;
  const cleanIds = [...new Set(
    projectIds
      .map((id) => parseInt(id, 10))
      .filter((id) => !isNaN(id) && id > 0)
  )];

  // Clear links no longer selected for this client
  const clearReq = new sql.Request(transaction).input('ClientId', sql.BigInt, clientId);
  if (cleanIds.length === 0) {
    await clearReq.query(`UPDATE ProjectMaster SET ClientId = NULL WHERE ClientId = @ClientId`);
    return;
  }

  const placeholders = cleanIds.map((_, idx) => `@ProjId${idx}`);
  const validateReq = new sql.Request(transaction);
  cleanIds.forEach((pid, idx) => validateReq.input(`ProjId${idx}`, sql.BigInt, pid));
  const checkRes = await validateReq.query(`SELECT ProjectId FROM ProjectMaster WHERE ProjectId IN (${placeholders.join(',')})`);
  if ((checkRes.recordset || []).length !== cleanIds.length) {
    throw createAppError(400, 'INVALID_PROJECT_ID', 'One or more selected projects do not exist.');
  }

  const clearNotInReq = new sql.Request(transaction).input('ClientId', sql.BigInt, clientId);
  cleanIds.forEach((pid, idx) => clearNotInReq.input(`ProjId${idx}`, sql.BigInt, pid));
  await clearNotInReq.query(`
    UPDATE ProjectMaster
    SET ClientId = NULL
    WHERE ClientId = @ClientId AND ProjectId NOT IN (${placeholders.join(',')})
  `);

  const setReq = new sql.Request(transaction).input('ClientId', sql.BigInt, clientId);
  cleanIds.forEach((pid, idx) => setReq.input(`ProjId${idx}`, sql.BigInt, pid));
  await setReq.query(`
    UPDATE ProjectMaster
    SET ClientId = @ClientId
    WHERE ProjectId IN (${placeholders.join(',')})
  `);
}

async function createClient(payload, actorUserId) {
  const name = String(payload?.clientName || '').trim();
  if (!name) {
    throw createAppError(400, 'VALIDATION_ERROR', 'Client Name is required.');
  }

  const pool = await sql.connect(config);
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const dupRes = await new sql.Request(transaction)
      .input('ClientName', sql.NVarChar(200), name)
      .query(`SELECT TOP 1 ClientId FROM ClientMaster WITH (UPDLOCK, HOLDLOCK) WHERE LOWER(LTRIM(RTRIM(ClientName))) = LOWER(@ClientName)`);
    if (dupRes.recordset?.length > 0) {
      throw createAppError(409, 'DUPLICATE_CLIENT', `Client "${name}" already exists.`);
    }

    const isIdentRes = await new sql.Request(transaction).query(
      `SELECT COLUMNPROPERTY(OBJECT_ID('dbo.ClientMaster'), 'ClientId', 'IsIdentity') AS isIdent`
    );
    const isIdentity = Boolean(isIdentRes.recordset?.[0]?.isIdent);

    const isActiveVal = payload?.isActive === undefined ? true : Boolean(payload.isActive);
    let clientId;
    if (isIdentity) {
      const insRes = await new sql.Request(transaction)
        .input('ClientName', sql.NVarChar(200), name)
        .input('ContactPerson', sql.NVarChar(100), payload?.contactPerson ? String(payload.contactPerson).trim().slice(0, 100) : null)
        .input('Email', sql.NVarChar(200), payload?.email ? String(payload.email).trim().slice(0, 200) : null)
        .input('Phone', sql.NVarChar(20), payload?.phone ? String(payload.phone).trim().slice(0, 20) : null)
        .input('Remarks', sql.NVarChar(1000), payload?.remarks ? String(payload.remarks).trim().slice(0, 1000) : null)
        .input('IsActive', sql.Bit, isActiveVal ? 1 : 0)
        .input('CreatedBy', sql.BigInt, actorUserId)
        .query(`
          INSERT INTO ClientMaster (ClientName, ContactPerson, Email, Phone, Remarks, IsActive, CreatedBy, CreatedAt)
          OUTPUT INSERTED.ClientId
          VALUES (@ClientName, @ContactPerson, @Email, @Phone, @Remarks, @IsActive, @CreatedBy, GETDATE())
        `);
      clientId = Number(insRes.recordset[0].ClientId);
    } else {
      const nextIdRes = await new sql.Request(transaction).query(
        `SELECT ISNULL(MAX(ClientId), 0) + 1 AS NextId FROM ClientMaster WITH (UPDLOCK, HOLDLOCK)`
      );
      clientId = Number(nextIdRes.recordset[0].NextId);
      await new sql.Request(transaction)
        .input('ClientId', sql.BigInt, clientId)
        .input('ClientName', sql.NVarChar(200), name)
        .input('ContactPerson', sql.NVarChar(100), payload?.contactPerson ? String(payload.contactPerson).trim().slice(0, 100) : null)
        .input('Email', sql.NVarChar(200), payload?.email ? String(payload.email).trim().slice(0, 200) : null)
        .input('Phone', sql.NVarChar(20), payload?.phone ? String(payload.phone).trim().slice(0, 20) : null)
        .input('Remarks', sql.NVarChar(1000), payload?.remarks ? String(payload.remarks).trim().slice(0, 1000) : null)
        .input('IsActive', sql.Bit, isActiveVal ? 1 : 0)
        .input('CreatedBy', sql.BigInt, actorUserId)
        .query(`
          INSERT INTO ClientMaster (ClientId, ClientName, ContactPerson, Email, Phone, Remarks, IsActive, CreatedBy, CreatedAt)
          VALUES (@ClientId, @ClientName, @ContactPerson, @Email, @Phone, @Remarks, @IsActive, @CreatedBy, GETDATE())
        `);
    }
    if (Array.isArray(payload?.projectIds)) {
      await syncClientProjectLinksInTx(transaction, clientId, payload.projectIds);
    }

    await transaction.commit();
    return await getClientDetails(clientId);
  } catch (err) {
    try { await transaction.rollback(); } catch {}
    throw err;
  }
}

async function updateClient(clientId, payload, actorUserId) {
  const parsedId = parseInt(clientId, 10);
  if (isNaN(parsedId) || parsedId <= 0) {
    throw createAppError(400, 'INVALID_CLIENT_ID', 'Invalid clientId parameter.');
  }

  const pool = await sql.connect(config);
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const existingRes = await new sql.Request(transaction)
      .input('ClientId', sql.BigInt, parsedId)
      .query(`SELECT TOP 1 * FROM ClientMaster WITH (UPDLOCK, HOLDLOCK) WHERE ClientId = @ClientId`);
    const existing = existingRes.recordset?.[0];
    if (!existing) {
      throw createAppError(404, 'CLIENT_NOT_FOUND', 'Client not found.');
    }

    const name = payload?.clientName !== undefined ? String(payload.clientName).trim() : existing.ClientName;
    if (!name) {
      throw createAppError(400, 'VALIDATION_ERROR', 'Client Name cannot be empty.');
    }

    const dupRes = await new sql.Request(transaction)
      .input('ClientName', sql.NVarChar(200), name)
      .input('ClientId', sql.BigInt, parsedId)
      .query(`
        SELECT TOP 1 ClientId FROM ClientMaster
        WHERE LOWER(LTRIM(RTRIM(ClientName))) = LOWER(@ClientName) AND ClientId <> @ClientId
      `);
    if (dupRes.recordset?.length > 0) {
      throw createAppError(409, 'DUPLICATE_CLIENT', `Another client named "${name}" already exists.`);
    }

    const isActiveVal = payload?.isActive !== undefined ? Boolean(payload.isActive) : Boolean(existing.IsActive);
    await new sql.Request(transaction)
      .input('ClientId', sql.BigInt, parsedId)
      .input('ClientName', sql.NVarChar(200), name)
      .input('ContactPerson', sql.NVarChar(100), payload?.contactPerson !== undefined ? (payload.contactPerson ? String(payload.contactPerson).trim().slice(0, 100) : null) : existing.ContactPerson)
      .input('Email', sql.NVarChar(200), payload?.email !== undefined ? (payload.email ? String(payload.email).trim().slice(0, 200) : null) : existing.Email)
      .input('Phone', sql.NVarChar(20), payload?.phone !== undefined ? (payload.phone ? String(payload.phone).trim().slice(0, 20) : null) : existing.Phone)
      .input('Remarks', sql.NVarChar(1000), payload?.remarks !== undefined ? (payload.remarks ? String(payload.remarks).trim().slice(0, 1000) : null) : existing.Remarks)
      .input('IsActive', sql.Bit, isActiveVal ? 1 : 0)
      .input('UpdatedBy', sql.BigInt, actorUserId)
      .query(`
        UPDATE ClientMaster
        SET ClientName = @ClientName,
            ContactPerson = @ContactPerson,
            Email = @Email,
            Phone = @Phone,
            Remarks = @Remarks,
            IsActive = @IsActive,
            UpdatedBy = @UpdatedBy,
            UpdatedAt = GETDATE()
        WHERE ClientId = @ClientId
      `);

    if (Array.isArray(payload?.projectIds)) {
      await syncClientProjectLinksInTx(transaction, parsedId, payload.projectIds);
    }

    await transaction.commit();
    return await getClientDetails(parsedId);
  } catch (err) {
    try { await transaction.rollback(); } catch {}
    throw err;
  }
}

// ================================
// 2. ELIGIBLE SHOTS & DELIVERIES
// ================================

async function getEligibleShots({ projectId, stageId, q } = {}) {
  const pool = await sql.connect(config);
  const req = pool.request();

  const where = [
    '(t.IsActive = 1 OR t.IsActive IS NULL)',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)',
    't.ShotID IS NOT NULL'
  ];

  if (projectId && projectId !== 'all') {
    const pid = parseInt(projectId, 10);
    if (!isNaN(pid) && pid > 0) {
      req.input('ProjectId', sql.BigInt, pid);
      where.push('pm.ProjectId = @ProjectId');
    }
  }
  if (stageId && stageId !== 'all') {
    const sid = parseInt(stageId, 10);
    if (!isNaN(sid) && sid > 0) {
      req.input('StageId', sql.BigInt, sid);
      where.push('t.WorkflowStageID = @StageId');
    }
  }
  if (q && String(q).trim()) {
    req.input('Q', sql.NVarChar(150), `%${String(q).trim()}%`);
    where.push(`(sm.ShotCode LIKE @Q OR t.TaskCode LIKE @Q)`);
  }

  const res = await req.query(`
    SELECT
      t.TaskID AS taskId,
      t.TaskCode AS taskCode,
      sm.ShotId AS shotId,
      sm.ShotCode AS shotCode,
      pm.ProjectId AS projectId,
      pm.ProjectCode AS projectCode,
      pm.ProjectName AS projectName,
      pm.ClientId AS linkedClientId,
      cm.ClientName AS linkedClientName,
      w.StageId AS stageId,
      w.StageName AS stageName,
      (${EFF_TASK_STATUS_TA}) AS effectiveStatusId,
      ISNULL(rv.approvedCount, 0) AS approvedReviewCount,
      rv.latestApprovalDate AS latestApprovalDate,
      ISNULL(rw.openReworkCount, 0) AS openReworkCount,
      latestSub.SubmissionID AS latestSubmissionId,
      latestSub.VersionLabel AS latestVersionLabel,
      latestSub.ClientStatus AS latestClientStatus,
      latestSub.RevisionRound AS latestRevisionRound,
      latestSub.SentDate AS latestSentDate,
      latestSub.ClientReviewedDate AS latestReviewedDate,
      latestSub.ClientFeedback AS latestClientFeedback,
      ISNULL(subCnt.totalVersions, 0) AS totalSubmittedVersions
    FROM TaskMaster t
    LEFT JOIN (
      SELECT TaskID, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
      FROM TaskAssignment
      GROUP BY TaskID
    ) ta ON t.TaskID = ta.TaskID
    INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    INNER JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    INNER JOIN ReelMaster r ON seq.ReelId = r.ReelId
    INNER JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
    LEFT JOIN ClientMaster cm ON pm.ClientId = cm.ClientId
    INNER JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
    INNER JOIN (
      SELECT TaskID, COUNT(*) AS approvedCount, MAX(ReviewDate) AS latestApprovalDate
      FROM TaskReview
      WHERE ReviewStatus = 'Approved'
      GROUP BY TaskID
    ) rv ON rv.TaskID = t.TaskID
    LEFT JOIN (
      SELECT TaskID, COUNT(*) AS openReworkCount
      FROM TaskRework
      WHERE ISNULL(IsDeleted, 0) = 0 AND ISNULL(IsCompleted, 0) = 0
      GROUP BY TaskID
    ) rw ON rw.TaskID = t.TaskID
    OUTER APPLY (
      SELECT TOP 1 s.SubmissionID, s.VersionLabel, s.ClientStatus, s.RevisionRound, s.SentDate, s.ClientReviewedDate, s.ClientFeedback
      FROM ShotClientSubmission s
      WHERE s.ShotID = sm.ShotId AND s.WorkflowStageID = t.WorkflowStageID AND ISNULL(s.IsDeleted, 0) = 0
      ORDER BY s.SentDate DESC, s.SubmissionID DESC
    ) latestSub
    OUTER APPLY (
      SELECT COUNT(*) AS totalVersions
      FROM ShotClientSubmission s2
      WHERE s2.ShotID = sm.ShotId AND s2.WorkflowStageID = t.WorkflowStageID AND ISNULL(s2.IsDeleted, 0) = 0
    ) subCnt
    WHERE ${where.join(' AND ')}
      AND (${EFF_TASK_STATUS_TA}) = 4
      AND ISNULL(rw.openReworkCount, 0) = 0
    ORDER BY
      CASE
        WHEN latestSub.SubmissionID IS NULL THEN 0
        WHEN latestSub.ClientStatus = 'CLIENT_REVISION' THEN 1
        ELSE 2
      END ASC,
      pm.ProjectName ASC,
      sm.ShotCode ASC
  `);

  const shots = (res.recordset || []).map((row) => {
    const latestStatus = row.latestClientStatus || null;
    const isEligible = !latestStatus || latestStatus === 'CLIENT_REVISION';
    const isResubmission = latestStatus === 'CLIENT_REVISION';
    const suggestedVersion = incrementVersionLabel(row.latestVersionLabel);

    let eligibilityReason = 'Ready for initial client submission';
    if (isResubmission) {
      eligibilityReason = `Internally re-approved after ${row.latestVersionLabel} Client Revision — ready for resubmission`;
    } else if (!isEligible) {
      eligibilityReason = `Locked: Active submission ${row.latestVersionLabel} is in ${latestStatus}`;
    }

    return {
      taskId: Number(row.taskId),
      taskCode: row.taskCode,
      shotId: Number(row.shotId),
      shotCode: row.shotCode,
      projectId: Number(row.projectId),
      projectCode: row.projectCode,
      projectName: row.projectName,
      linkedClientId: row.linkedClientId ? Number(row.linkedClientId) : null,
      linkedClientName: row.linkedClientName || null,
      stageId: Number(row.stageId),
      stageName: row.stageName,
      latestApprovalDate: row.latestApprovalDate,
      latestSubmissionId: row.latestSubmissionId ? Number(row.latestSubmissionId) : null,
      latestVersionLabel: row.latestVersionLabel || null,
      latestClientStatus: latestStatus,
      latestRevisionRound: Number(row.latestRevisionRound || 0),
      totalSubmittedVersions: Number(row.totalSubmittedVersions || 0),
      suggestedVersion,
      isResubmission,
      isEligible,
      eligibilityReason
    };
  });

  return { success: true, shots };
}

async function createClientDeliveries({ clientId, projectId, stageId, deliveryReference, remarks, items }, actorUserId) {
  const parsedClientId = parseInt(clientId, 10);
  if (isNaN(parsedClientId) || parsedClientId <= 0) {
    throw createAppError(400, 'INVALID_CLIENT_ID', 'Valid Client selection is required.');
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw createAppError(400, 'EMPTY_SUBMISSION', 'Select at least one internally approved shot to submit.');
  }

  const pool = await sql.connect(config);
  const transaction = new sql.Transaction(pool);
  await transaction.begin();

  try {
    // 1. Validate active client
    const clientRes = await new sql.Request(transaction)
      .input('ClientId', sql.BigInt, parsedClientId)
      .query(`SELECT TOP 1 ClientId, ClientName, IsActive FROM ClientMaster WHERE ClientId = @ClientId`);
    const client = clientRes.recordset?.[0];
    if (!client) {
      throw createAppError(404, 'CLIENT_NOT_FOUND', 'Selected client does not exist.');
    }
    if (!Boolean(client.IsActive)) {
      throw createAppError(400, 'CLIENT_INACTIVE', 'Cannot submit deliverables to an inactive client.');
    }

    const createdSubmissions = [];
    const seenKeys = new Set();

    for (const rawItem of items) {
      const parsedShotId = parseInt(rawItem?.shotId, 10);
      const parsedTaskId = rawItem?.taskId ? parseInt(rawItem.taskId, 10) : null;
      const parsedItemStageId = rawItem?.stageId ? parseInt(rawItem.stageId, 10) : (stageId && stageId !== 'all' ? parseInt(stageId, 10) : null);
      const versionLabel = String(rawItem?.versionLabel || '').trim();

      if (isNaN(parsedShotId) || parsedShotId <= 0) {
        throw createAppError(400, 'INVALID_SHOT_ID', 'Each submission item must include a valid shotId.');
      }
      if (!versionLabel || versionLabel.length > 50) {
        throw createAppError(400, 'INVALID_VERSION', `Shot ${parsedShotId} requires a valid version label (1–50 characters).`);
      }

      // Lock matching active TaskMaster row + check internal approval
      const taskReq = new sql.Request(transaction)
        .input('ShotId', sql.BigInt, parsedShotId);
      let taskFilter = '';
      if (parsedTaskId && !isNaN(parsedTaskId)) {
        taskReq.input('TaskId', sql.BigInt, parsedTaskId);
        taskFilter += ' AND t.TaskID = @TaskId';
      }
      if (parsedItemStageId && !isNaN(parsedItemStageId)) {
        taskReq.input('StageId', sql.BigInt, parsedItemStageId);
        taskFilter += ' AND t.WorkflowStageID = @StageId';
      }

      const taskRes = await taskReq.query(`
        SELECT TOP 1
          t.TaskID, t.TaskCode, t.ShotID, t.WorkflowStageID, t.StatusID AS TaskStatusID,
          pm.ProjectId, pm.ProjectCode, pm.ProjectName,
          sm.ShotCode, w.StageName
        FROM TaskMaster t WITH (UPDLOCK, HOLDLOCK)
        INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        INNER JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        INNER JOIN ReelMaster r ON seq.ReelId = r.ReelId
        INNER JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        INNER JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
        WHERE t.ShotID = @ShotId
          AND (t.IsActive = 1 OR t.IsActive IS NULL)
          AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
          ${taskFilter}
        ORDER BY t.TaskID DESC
      `);

      const task = taskRes.recordset?.[0];
      if (!task) {
        throw createAppError(404, 'TASK_NOT_FOUND', `No active pipeline task found for Shot ${parsedShotId}.`);
      }

      if (projectId && projectId !== 'all' && Number(task.ProjectId) !== parseInt(projectId, 10)) {
        throw createAppError(400, 'PROJECT_MISMATCH', `Shot ${task.ShotCode} does not belong to the selected project.`);
      }

      const dedupKey = `${task.ShotID}-${task.WorkflowStageID}`;
      if (seenKeys.has(dedupKey)) {
        throw createAppError(400, 'DUPLICATE_IN_BATCH', `Duplicate shot/stage in submission batch: ${task.ShotCode} (${task.StageName}).`);
      }
      seenKeys.add(dedupKey);

      // Verify task assignments & effective Completed status
      const assignRes = await new sql.Request(transaction)
        .input('TaskId', sql.BigInt, task.TaskID)
        .query(`SELECT AssignmentID, StatusID FROM TaskAssignment WITH (UPDLOCK, HOLDLOCK) WHERE TaskID = @TaskId`);
      const assignments = assignRes.recordset || [];
      const effectiveStatus = resolveEffectiveTaskStatusId(assignments.map((a) => a.StatusID), task.TaskStatusID);

      if (effectiveStatus !== 4) {
        throw createAppError(400, 'SHOT_NOT_INTERNALLY_APPROVED', `Shot ${task.ShotCode} (${task.StageName}) is not in Completed status (effective status: ${effectiveStatus}). Only internally approved shots can be delivered.`);
      }

      // Verify Internal TaskReview Approval exists & no open internal/client rework remains
      const revCheck = await new sql.Request(transaction)
        .input('TaskId', sql.BigInt, task.TaskID)
        .query(`
          SELECT
            (SELECT COUNT(*) FROM TaskReview WHERE TaskID = @TaskId AND ReviewStatus = 'Approved') AS approvedCnt,
            (SELECT COUNT(*) FROM TaskRework WHERE TaskID = @TaskId AND ISNULL(IsDeleted, 0) = 0 AND ISNULL(IsCompleted, 0) = 0) AS openReworkCnt
        `);
      const { approvedCnt, openReworkCnt } = revCheck.recordset[0];
      if (!approvedCnt || approvedCnt <= 0) {
        throw createAppError(400, 'SHOT_NOT_INTERNALLY_APPROVED', `Shot ${task.ShotCode} (${task.StageName}) has no Approved internal TaskReview record.`);
      }
      if (openReworkCnt > 0) {
        throw createAppError(400, 'SHOT_HAS_OPEN_REWORK', `Shot ${task.ShotCode} (${task.StageName}) still has uncompleted rework tasks.`);
      }

      // Lock prior active submissions for this (ShotID, WorkflowStageID)
      const prevRes = await new sql.Request(transaction)
        .input('ShotId', sql.BigInt, task.ShotID)
        .input('StageId', sql.BigInt, task.WorkflowStageID)
        .query(`
          SELECT SubmissionID, VersionLabel, ClientStatus, RevisionRound
          FROM ShotClientSubmission WITH (UPDLOCK, HOLDLOCK)
          WHERE ShotID = @ShotId AND WorkflowStageID = @StageId AND ISNULL(IsDeleted, 0) = 0
          ORDER BY SentDate DESC, SubmissionID DESC
        `);
      const existingSubs = prevRes.recordset || [];
      const latestSub = existingSubs[0] || null;

      if (latestSub && latestSub.ClientStatus !== 'CLIENT_REVISION') {
        throw createAppError(
          409,
          'DUPLICATE_ACTIVE_SUBMISSION',
          `Shot ${task.ShotCode} (${task.StageName}) already has an active ${latestSub.ClientStatus} submission (${latestSub.VersionLabel}).`
        );
      }

      if (existingSubs.some((s) => String(s.VersionLabel).toLowerCase() === versionLabel.toLowerCase())) {
        throw createAppError(
          409,
          'DUPLICATE_VERSION_LABEL',
          `Version "${versionLabel}" was already submitted for ${task.ShotCode} (${task.StageName}). Provide a new version label such as ${incrementVersionLabel(latestSub?.VersionLabel)}.`
        );
      }

      // Also verify task internal re-approval happened AFTER the latest CLIENT_REVISION review date (when resubmitting)
      const isResubmission = Boolean(latestSub && latestSub.ClientStatus === 'CLIENT_REVISION');
      const revisionRound = isResubmission ? Number(latestSub.RevisionRound || 0) : 0;

      const itemDeliveryRef = (rawItem?.deliveryReference !== undefined ? rawItem.deliveryReference : deliveryReference) || null;
      const itemRemarks = (rawItem?.remarks !== undefined ? rawItem.remarks : remarks) || null;

      const insSubRes = await new sql.Request(transaction)
        .input('ShotId', sql.BigInt, task.ShotID)
        .input('TaskId', sql.BigInt, task.TaskID)
        .input('ProjectId', sql.BigInt, task.ProjectId)
        .input('StageId', sql.BigInt, task.WorkflowStageID)
        .input('ClientId', sql.BigInt, parsedClientId)
        .input('VersionLabel', sql.NVarChar(50), versionLabel)
        .input('RevisionRound', sql.Int, revisionRound)
        .input('IsResubmission', sql.Bit, isResubmission ? 1 : 0)
        .input('PreviousSubmissionId', sql.BigInt, isResubmission ? latestSub.SubmissionID : null)
        .input('SubmittedBy', sql.BigInt, actorUserId)
        .input('DeliveryReference', sql.NVarChar(500), itemDeliveryRef ? String(itemDeliveryRef).trim().slice(0, 500) : null)
        .input('Remarks', sql.NVarChar(1000), itemRemarks ? String(itemRemarks).trim().slice(0, 1000) : null)
        .query(`
          INSERT INTO ShotClientSubmission (
            ShotID, TaskID, ProjectID, WorkflowStageID, ClientID, VersionLabel,
            ClientStatus, RevisionRound, IsResubmission, PreviousSubmissionID,
            SentDate, SubmittedBy, DeliveryReference, Remarks, IsDeleted, CreatedAt
          )
          OUTPUT INSERTED.SubmissionID, INSERTED.SentDate
          VALUES (
            @ShotId, @TaskId, @ProjectId, @StageId, @ClientId, @VersionLabel,
            'SENT', @RevisionRound, @IsResubmission, @PreviousSubmissionId,
            GETDATE(), @SubmittedBy, @DeliveryReference, @Remarks, 0, GETDATE()
          )
        `);

      const submissionId = Number(insSubRes.recordset[0].SubmissionID);
      const sentDate = insSubRes.recordset[0].SentDate;

      await new sql.Request(transaction)
        .input('SubmissionId', sql.BigInt, submissionId)
        .input('ShotId', sql.BigInt, task.ShotID)
        .input('ActionType', sql.VarChar(50), isResubmission ? 'RESUBMITTED' : 'SUBMITTED')
        .input('FromStatus', sql.VarChar(30), isResubmission ? 'CLIENT_REVISION' : null)
        .input('ToStatus', sql.VarChar(30), 'SENT')
        .input('ActorUserId', sql.BigInt, actorUserId)
        .input('Remarks', sql.NVarChar(2000), itemRemarks ? String(itemRemarks).trim().slice(0, 2000) : `Submitted version ${versionLabel} to ${client.ClientName}`)
        .query(`
          INSERT INTO ShotClientSubmissionHistory (
            SubmissionID, ShotID, ActionType, FromStatus, ToStatus, ActorUserID, Remarks, ActionDate
          )
          VALUES (
            @SubmissionId, @ShotId, @ActionType, @FromStatus, @ToStatus, @ActorUserId, @Remarks, GETDATE()
          )
        `);

      createdSubmissions.push({
        submissionId,
        shotId: Number(task.ShotID),
        shotCode: task.ShotCode,
        taskId: Number(task.TaskID),
        projectId: Number(task.ProjectId),
        projectCode: task.ProjectCode,
        stageId: Number(task.WorkflowStageID),
        stageName: task.StageName,
        clientId: parsedClientId,
        clientName: client.ClientName,
        versionLabel,
        clientStatus: 'SENT',
        revisionRound,
        isResubmission,
        sentDate
      });
    }

    await transaction.commit();
    return {
      success: true,
      message: `${createdSubmissions.length} shot(s) submitted to client "${client.ClientName}".`,
      submissions: createdSubmissions
    };
  } catch (err) {
    try { await transaction.rollback(); } catch {}
    throw err;
  }
}

async function listClientDeliveries({ clientId, projectId, stageId, status, dateRange, startDate, endDate, q } = {}) {
  const pool = await sql.connect(config);
  const req = pool.request();
  const where = ['ISNULL(s.IsDeleted, 0) = 0'];

  if (clientId && clientId !== 'all') {
    const cid = parseInt(clientId, 10);
    if (!isNaN(cid) && cid > 0) {
      req.input('ClientId', sql.BigInt, cid);
      where.push('s.ClientID = @ClientId');
    }
  }
  if (projectId && projectId !== 'all') {
    const pid = parseInt(projectId, 10);
    if (!isNaN(pid) && pid > 0) {
      req.input('ProjectId', sql.BigInt, pid);
      where.push('s.ProjectID = @ProjectId');
    }
  }
  if (stageId && stageId !== 'all') {
    const sid = parseInt(stageId, 10);
    if (!isNaN(sid) && sid > 0) {
      req.input('StageId', sql.BigInt, sid);
      where.push('s.WorkflowStageID = @StageId');
    }
  }
  if (status && status !== 'ALL' && status !== 'all') {
    if (status === 'PENDING_ALL') {
      where.push(`s.ClientStatus IN ('SENT', 'REVIEW_PENDING', 'ARTIST_RESUBMITTED', 'LEAD_ACCEPTED')`);
    } else {
      req.input('ClientStatus', sql.VarChar(30), String(status).trim().toUpperCase());
      where.push('s.ClientStatus = @ClientStatus');
    }
  }
  const dw = resolveClientWorkflowDateRange({ dateRange, startDate, endDate });
  if (dw.hasDateFilter) {
    req.input('StartDTStr', sql.VarChar(30), dw.startDT);
    req.input('EndDTStr', sql.VarChar(30), dw.endDT);
    where.push('s.SentDate >= CAST(@StartDTStr AS DATETIME2) AND s.SentDate <= CAST(@EndDTStr AS DATETIME2)');
  }
  if (q && String(q).trim()) {
    req.input('Q', sql.NVarChar(150), `%${String(q).trim()}%`);
    where.push(`(sm.ShotCode LIKE @Q OR s.VersionLabel LIKE @Q OR cm.ClientName LIKE @Q OR ISNULL(s.DeliveryReference, '') LIKE @Q)`);
  }

  const res = await req.query(`
    SELECT
      s.SubmissionID AS submissionId,
      s.ShotID AS shotId,
      sm.ShotCode AS shotCode,
      s.TaskID AS taskId,
      t.TaskCode AS taskCode,
      s.ProjectID AS projectId,
      pm.ProjectCode AS projectCode,
      pm.ProjectName AS projectName,
      s.WorkflowStageID AS stageId,
      w.StageName AS stageName,
      s.ClientID AS clientId,
      cm.ClientName AS clientName,
      s.VersionLabel AS versionLabel,
      s.ClientStatus AS clientStatus,
      s.RevisionRound AS revisionRound,
      s.IsResubmission AS isResubmission,
      s.PreviousSubmissionID AS previousSubmissionId,
      s.SentDate AS sentDate,
      s.ClientReviewedDate AS clientReviewedDate,
      s.SubmittedBy AS submittedById,
      subUser.FullName AS submittedByName,
      s.ReviewedByUserID AS reviewedById,
      revUser.FullName AS reviewedByName,
      s.DeliveryReference AS deliveryReference,
      s.Remarks AS remarks,
      s.ClientFeedback AS clientFeedback,
      s.TaskReworkID AS taskReworkId,
      (SELECT COUNT(*) FROM ShotClientSubmission sAll WHERE sAll.ShotID = s.ShotID AND sAll.WorkflowStageID = s.WorkflowStageID AND ISNULL(sAll.IsDeleted, 0) = 0) AS totalVersions,
      CASE
        WHEN EXISTS (
          SELECT 1 FROM ShotClientSubmission sNew
          WHERE sNew.ShotID = s.ShotID AND sNew.WorkflowStageID = s.WorkflowStageID
            AND ISNULL(sNew.IsDeleted, 0) = 0
            AND (sNew.SentDate > s.SentDate OR (sNew.SentDate = s.SentDate AND sNew.SubmissionID > s.SubmissionID))
        ) THEN 0 ELSE 1
      END AS isLatestVersion
    FROM ShotClientSubmission s
    INNER JOIN ShotMaster sm ON s.ShotID = sm.ShotId
    LEFT JOIN TaskMaster t ON s.TaskID = t.TaskID
    INNER JOIN ProjectMaster pm ON s.ProjectID = pm.ProjectId
    INNER JOIN WorkflowStageMaster w ON s.WorkflowStageID = w.StageId
    INNER JOIN ClientMaster cm ON s.ClientID = cm.ClientId
    LEFT JOIN UserMaster subUser ON s.SubmittedBy = subUser.UserId
    LEFT JOIN UserMaster revUser ON s.ReviewedByUserID = revUser.UserId
    WHERE ${where.join(' AND ')}
    ORDER BY s.SentDate DESC, s.SubmissionID DESC
  `);

  const submissions = (res.recordset || []).map((r) => ({
    submissionId: Number(r.submissionId),
    shotId: Number(r.shotId),
    shotCode: r.shotCode,
    taskId: r.taskId ? Number(r.taskId) : null,
    taskCode: r.taskCode || null,
    projectId: Number(r.projectId),
    projectCode: r.projectCode,
    projectName: r.projectName,
    stageId: Number(r.stageId),
    stageName: r.stageName,
    clientId: Number(r.clientId),
    clientName: r.clientName,
    versionLabel: r.versionLabel,
    clientStatus: r.clientStatus,
    revisionRound: Number(r.revisionRound || 0),
    isResubmission: Boolean(r.isResubmission),
    previousSubmissionId: r.previousSubmissionId ? Number(r.previousSubmissionId) : null,
    sentDate: r.sentDate,
    clientReviewedDate: r.clientReviewedDate,
    submittedById: Number(r.submittedById),
    submittedByName: r.submittedByName || '-',
    reviewedById: r.reviewedById ? Number(r.reviewedById) : null,
    reviewedByName: r.reviewedByName || null,
    deliveryReference: r.deliveryReference || '',
    remarks: r.remarks || '',
    clientFeedback: r.clientFeedback || '',
    taskReworkId: r.taskReworkId ? Number(r.taskReworkId) : null,
    totalVersions: Number(r.totalVersions || 1),
    isLatestVersion: Boolean(r.isLatestVersion)
  }));

  return { success: true, submissions };
}

async function getSubmissionHistory(submissionId) {
  const parsedId = parseInt(submissionId, 10);
  if (isNaN(parsedId) || parsedId <= 0) {
    throw createAppError(400, 'INVALID_SUBMISSION_ID', 'Invalid submissionId parameter.');
  }

  const pool = await sql.connect(config);
  const subRes = await pool.request()
    .input('SubmissionId', sql.BigInt, parsedId)
    .query(`
      SELECT
        s.*,
        sm.ShotCode, pm.ProjectCode, pm.ProjectName, w.StageName, cm.ClientName, t.TaskCode,
        subUser.FullName AS SubmittedByName, revUser.FullName AS ReviewedByName
      FROM ShotClientSubmission s
      INNER JOIN ShotMaster sm ON s.ShotID = sm.ShotId
      INNER JOIN ProjectMaster pm ON s.ProjectID = pm.ProjectId
      INNER JOIN WorkflowStageMaster w ON s.WorkflowStageID = w.StageId
      INNER JOIN ClientMaster cm ON s.ClientID = cm.ClientId
      LEFT JOIN TaskMaster t ON s.TaskID = t.TaskID
      LEFT JOIN UserMaster subUser ON s.SubmittedBy = subUser.UserId
      LEFT JOIN UserMaster revUser ON s.ReviewedByUserID = revUser.UserId
      WHERE s.SubmissionID = @SubmissionId AND ISNULL(s.IsDeleted, 0) = 0
    `);

  const sub = subRes.recordset?.[0];
  if (!sub) {
    throw createAppError(404, 'SUBMISSION_NOT_FOUND', 'Client submission not found.');
  }

  const [versionsRes, auditRes] = await Promise.all([
    pool.request()
      .input('ShotId', sql.BigInt, sub.ShotID)
      .input('StageId', sql.BigInt, sub.WorkflowStageID)
      .query(`
        SELECT
          s.SubmissionID AS submissionId,
          s.VersionLabel AS versionLabel,
          s.ClientStatus AS clientStatus,
          s.RevisionRound AS revisionRound,
          s.IsResubmission AS isResubmission,
          s.PreviousSubmissionID AS previousSubmissionId,
          s.SentDate AS sentDate,
          s.ClientReviewedDate AS clientReviewedDate,
          s.DeliveryReference AS deliveryReference,
          s.Remarks AS remarks,
          s.ClientFeedback AS clientFeedback,
          s.TaskReworkID AS taskReworkId,
          rw.IsCompleted AS reworkCompleted,
          subUser.FullName AS submittedByName,
          revUser.FullName AS reviewedByName
        FROM ShotClientSubmission s
        LEFT JOIN TaskRework rw ON s.TaskReworkID = rw.ReworkID
        LEFT JOIN UserMaster subUser ON s.SubmittedBy = subUser.UserId
        LEFT JOIN UserMaster revUser ON s.ReviewedByUserID = revUser.UserId
        WHERE s.ShotID = @ShotId AND s.WorkflowStageID = @StageId AND ISNULL(s.IsDeleted, 0) = 0
        ORDER BY s.SentDate ASC, s.SubmissionID ASC
      `),
    pool.request()
      .input('ShotId', sql.BigInt, sub.ShotID)
      .input('StageId', sql.BigInt, sub.WorkflowStageID)
      .query(`
        SELECT
          h.HistoryID AS historyId,
          h.SubmissionID AS submissionId,
          s.VersionLabel AS versionLabel,
          h.ActionType AS actionType,
          h.FromStatus AS fromStatus,
          h.ToStatus AS toStatus,
          h.Remarks AS remarks,
          h.ActionDate AS actionDate,
          u.FullName AS actorName
        FROM ShotClientSubmissionHistory h
        INNER JOIN ShotClientSubmission s ON h.SubmissionID = s.SubmissionID
        LEFT JOIN UserMaster u ON h.ActorUserID = u.UserId
        WHERE s.ShotID = @ShotId AND s.WorkflowStageID = @StageId AND ISNULL(s.IsDeleted, 0) = 0
        ORDER BY h.ActionDate ASC, h.HistoryID ASC
      `)
  ]);

  return {
    success: true,
    submission: {
      submissionId: Number(sub.SubmissionID),
      shotId: Number(sub.ShotID),
      shotCode: sub.ShotCode,
      taskId: sub.TaskID ? Number(sub.TaskID) : null,
      taskCode: sub.TaskCode || null,
      projectId: Number(sub.ProjectID),
      projectCode: sub.ProjectCode,
      projectName: sub.ProjectName,
      stageId: Number(sub.WorkflowStageID),
      stageName: sub.StageName,
      clientId: Number(sub.ClientID),
      clientName: sub.ClientName,
      versionLabel: sub.VersionLabel,
      clientStatus: sub.ClientStatus,
      revisionRound: Number(sub.RevisionRound || 0),
      sentDate: sub.SentDate,
      clientReviewedDate: sub.ClientReviewedDate,
      deliveryReference: sub.DeliveryReference || '',
      remarks: sub.Remarks || '',
      clientFeedback: sub.ClientFeedback || '',
      submittedByName: sub.SubmittedByName || '-',
      reviewedByName: sub.ReviewedByName || null
    },
    versions: (versionsRes.recordset || []).map((v) => ({
      submissionId: Number(v.submissionId),
      versionLabel: v.versionLabel,
      clientStatus: v.clientStatus,
      revisionRound: Number(v.revisionRound || 0),
      isResubmission: Boolean(v.isResubmission),
      previousSubmissionId: v.previousSubmissionId ? Number(v.previousSubmissionId) : null,
      sentDate: v.sentDate,
      clientReviewedDate: v.clientReviewedDate,
      deliveryReference: v.deliveryReference || '',
      remarks: v.remarks || '',
      clientFeedback: v.clientFeedback || '',
      taskReworkId: v.taskReworkId ? Number(v.taskReworkId) : null,
      reworkCompleted: v.reworkCompleted !== null && v.reworkCompleted !== undefined ? Boolean(v.reworkCompleted) : null,
      submittedByName: v.submittedByName || '-',
      reviewedByName: v.reviewedByName || null
    })),
    history: (auditRes.recordset || []).map((h) => ({
      historyId: Number(h.historyId),
      submissionId: Number(h.submissionId),
      versionLabel: h.versionLabel,
      actionType: h.actionType,
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      remarks: h.remarks || '',
      actionDate: h.actionDate,
      actorName: h.actorName || '-'
    }))
  };
}

// =====================================
// 3. CLIENT REVIEWS & DECISION WORKFLOW
// =====================================

async function listClientReviews(filters = {}) {
  const status = filters.status || 'PENDING_ALL';
  return await listClientDeliveries({ ...filters, status });
}

async function recordClientDecision(submissionId, { decision, feedback }, actorUserId) {
  const parsedId = parseInt(submissionId, 10);
  if (isNaN(parsedId) || parsedId <= 0) {
    throw createAppError(400, 'INVALID_SUBMISSION_ID', 'Invalid submissionId parameter.');
  }
  const normalizedDecision = String(decision || '').trim().toUpperCase();
  if (!['REVIEW_PENDING', 'APPROVED', 'CLIENT_REVISION'].includes(normalizedDecision)) {
    throw createAppError(400, 'INVALID_DECISION', 'Decision must be REVIEW_PENDING, APPROVED, or CLIENT_REVISION.');
  }
  const cleanFeedback = feedback ? String(feedback).trim() : '';
  if (normalizedDecision === 'CLIENT_REVISION' && !cleanFeedback) {
    throw createAppError(400, 'FEEDBACK_REQUIRED', 'Client feedback / revision notes are mandatory when requesting Client Revision.');
  }

  const pool = await sql.connect(config);
  const transaction = new sql.Transaction(pool);
  await transaction.begin();

  try {
    const subRes = await new sql.Request(transaction)
      .input('SubmissionId', sql.BigInt, parsedId)
      .query(`
        SELECT s.*, sm.ShotCode, cm.ClientName
        FROM ShotClientSubmission s WITH (UPDLOCK, HOLDLOCK)
        INNER JOIN ShotMaster sm ON s.ShotID = sm.ShotId
        INNER JOIN ClientMaster cm ON s.ClientID = cm.ClientId
        WHERE s.SubmissionID = @SubmissionId AND ISNULL(s.IsDeleted, 0) = 0
      `);

    const sub = subRes.recordset?.[0];
    if (!sub) {
      throw createAppError(404, 'SUBMISSION_NOT_FOUND', 'Client submission not found.');
    }

    const fromStatus = sub.ClientStatus;
    if (normalizedDecision === 'REVIEW_PENDING' && fromStatus !== 'SENT') {
      throw createAppError(409, 'INVALID_STATUS_TRANSITION', `Cannot mark submission ${sub.VersionLabel} as REVIEW_PENDING from ${fromStatus}.`);
    }
    if ((normalizedDecision === 'APPROVED' || normalizedDecision === 'CLIENT_REVISION') && !['SENT', 'REVIEW_PENDING'].includes(fromStatus)) {
      throw createAppError(409, 'INVALID_STATUS_TRANSITION', `Submission ${sub.VersionLabel} has already been decided (${fromStatus}). Revised shots require submitting a new version.`);
    }

    let linkedReworkId = sub.TaskReworkID ? Number(sub.TaskReworkID) : null;
    let newRevisionRound = Number(sub.RevisionRound || 0);
    let reopenedTaskId = sub.TaskID ? Number(sub.TaskID) : null;

    if (normalizedDecision === 'CLIENT_REVISION') {
      newRevisionRound += 1;

      // Locate & lock corresponding active stage TaskMaster
      const taskReq = new sql.Request(transaction)
        .input('ShotId', sql.BigInt, sub.ShotID)
        .input('StageId', sql.BigInt, sub.WorkflowStageID);
      if (reopenedTaskId) {
        taskReq.input('TaskId', sql.BigInt, reopenedTaskId);
      }

      const taskRes = await taskReq.query(`
        SELECT TOP 1 TaskID, TaskCode, StatusID
        FROM TaskMaster WITH (UPDLOCK, HOLDLOCK)
        WHERE ${reopenedTaskId ? 'TaskID = @TaskId' : 'ShotID = @ShotId AND WorkflowStageID = @StageId'}
          AND (IsActive = 1 OR IsActive IS NULL)
          AND (IsDeleted = 0 OR IsDeleted IS NULL)
        ORDER BY TaskID DESC
      `);

      const task = taskRes.recordset?.[0];
      if (!task) {
        throw createAppError(404, 'TASK_NOT_FOUND', `Corresponding stage task for ${sub.ShotCode} could not be located to reopen.`);
      }
      reopenedTaskId = Number(task.TaskID);

      // Lock TaskAssignment rows safely
      const assignRes = await new sql.Request(transaction)
        .input('TaskId', sql.BigInt, reopenedTaskId)
        .query(`
          SELECT AssignmentID, UserID, AssignedBy, StatusID
          FROM TaskAssignment WITH (UPDLOCK, HOLDLOCK)
          WHERE TaskID = @TaskId
          ORDER BY AssignmentID ASC
        `);
      const assignments = assignRes.recordset || [];
      const primaryAssign = assignments.find((a) => parseInt(a.StatusID, 10) === 4) || assignments[0] || null;

      // Prevent duplicate TaskRework on the same submission
      if (!linkedReworkId) {
        const roundRes = await new sql.Request(transaction)
          .input('TaskId', sql.BigInt, reopenedTaskId)
          .query(`SELECT ISNULL(MAX(ReworkRound), 0) + 1 AS NextRound FROM TaskRework WHERE TaskID = @TaskId`);
        const nextRound = Number(roundRes.recordset[0].NextRound || 1);

        const insRew = await new sql.Request(transaction)
          .input('TaskId', sql.BigInt, reopenedTaskId)
          .input('RequestedBy', sql.BigInt, actorUserId)
          .input('Reason', sql.VarChar(500), 'Client Revision')
          .input('ReviewerRemarks', sql.NVarChar(2000), cleanFeedback.slice(0, 2000))
          .input('AssignedToUserID', sql.BigInt, primaryAssign?.UserID || null)
          .input('AssignedByUserID', sql.BigInt, primaryAssign?.AssignedBy || actorUserId)
          .input('ReworkRound', sql.Int, nextRound)
          .input('CreatedBy', sql.BigInt, actorUserId)
          .query(`
            INSERT INTO TaskRework (
              TaskID, RequestedBy, RequestedDate, Reason, StatusID, ReviewID,
              AssignedToUserID, AssignedByUserID, ReworkRound,
              PreviousWorkedMinutes, AdditionalWorkedMinutes, TotalWorkedMinutes,
              ReviewerRemarks, IsCompleted, CreatedBy, CreatedDate, IsDeleted
            )
            OUTPUT INSERTED.ReworkID
            VALUES (
              @TaskId, @RequestedBy, GETDATE(), @Reason, 5, NULL,
              @AssignedToUserID, @AssignedByUserID, @ReworkRound,
              0, 0, 0,
              @ReviewerRemarks, 0, @CreatedBy, GETDATE(), 0
            )
          `);
        linkedReworkId = Number(insRew.recordset[0].ReworkID);
      }

      // Reopen completed assignments to Rework (StatusID = 5) without touching TaskReview records
      await new sql.Request(transaction)
        .input('TaskId', sql.BigInt, reopenedTaskId)
        .query(`
          UPDATE TaskAssignment
          SET StatusID = 5
          WHERE TaskID = @TaskId AND StatusID = 4
        `);

      // Sync TaskMaster StatusID via shared authoritative rollup
      const syncRes = await syncTaskMasterStatusInTx(transaction, reopenedTaskId, actorUserId);

      // Log TaskHistory + Notify assigned artists cleanly
      const oldStatusId = parseInt(task.StatusID, 10) || 4;
      await logTaskHistory(
        transaction,
        reopenedTaskId,
        oldStatusId,
        syncRes.newStatusId,
        actorUserId,
        `Client Revision (${sub.VersionLabel} · ${sub.ClientName}): ${cleanFeedback}`.slice(0, 500)
      );

      const notifiedUsers = new Set();
      for (const a of assignments) {
        if (a.UserID && !notifiedUsers.has(Number(a.UserID))) {
          notifiedUsers.add(Number(a.UserID));
          await createNotification(
            transaction,
            a.UserID,
            'CLIENT_REVISION',
            'Client Revision Requested',
            `Client revision requested for ${sub.ShotCode} (${sub.VersionLabel}): ${cleanFeedback}`.slice(0, 450),
            reopenedTaskId
          );
        }
      }
    }

    // Update ShotClientSubmission cleanly
    const isFinalDecision = normalizedDecision === 'APPROVED' || normalizedDecision === 'CLIENT_REVISION';
    await new sql.Request(transaction)
      .input('SubmissionId', sql.BigInt, parsedId)
      .input('ClientStatus', sql.VarChar(30), normalizedDecision)
      .input('RevisionRound', sql.Int, newRevisionRound)
      .input('ReviewedByUserId', sql.BigInt, isFinalDecision ? actorUserId : null)
      .input('ClientFeedback', sql.NVarChar(2000), cleanFeedback ? cleanFeedback.slice(0, 2000) : null)
      .input('TaskReworkId', sql.BigInt, linkedReworkId)
      .query(`
        UPDATE ShotClientSubmission
        SET ClientStatus = @ClientStatus,
            RevisionRound = @RevisionRound,
            ClientReviewedDate = ${isFinalDecision ? 'GETDATE()' : 'ClientReviewedDate'},
            ReviewedByUserID = ISNULL(@ReviewedByUserId, ReviewedByUserID),
            ClientFeedback = COALESCE(@ClientFeedback, ClientFeedback),
            TaskReworkID = ISNULL(@TaskReworkId, TaskReworkID),
            UpdatedAt = GETDATE()
        WHERE SubmissionID = @SubmissionId
      `);

    const actionTypeMap = {
      REVIEW_PENDING: 'MARKED_REVIEW_PENDING',
      APPROVED: 'CLIENT_APPROVED',
      CLIENT_REVISION: 'CLIENT_REVISION_REQUESTED'
    };

    await new sql.Request(transaction)
      .input('SubmissionId', sql.BigInt, parsedId)
      .input('ShotId', sql.BigInt, sub.ShotID)
      .input('ActionType', sql.VarChar(50), actionTypeMap[normalizedDecision])
      .input('FromStatus', sql.VarChar(30), fromStatus)
      .input('ToStatus', sql.VarChar(30), normalizedDecision)
      .input('ActorUserId', sql.BigInt, actorUserId)
      .input('Remarks', sql.NVarChar(2000), cleanFeedback || `Status updated to ${normalizedDecision}`)
      .query(`
        INSERT INTO ShotClientSubmissionHistory (
          SubmissionID, ShotID, ActionType, FromStatus, ToStatus, ActorUserID, Remarks, ActionDate
        )
        VALUES (
          @SubmissionId, @ShotId, @ActionType, @FromStatus, @ToStatus, @ActorUserId, @Remarks, GETDATE()
        )
      `);

    await transaction.commit();
    return await getSubmissionHistory(parsedId);
  } catch (err) {
    try { await transaction.rollback(); } catch {}
    throw err;
  }
}

const MANUAL_CLIENT_STATUS_OPTIONS = {
  CLIENT_REVISION: { code: 'CLIENT_REVISION', label: 'Client Revision' },
  CLIENTREVISION: { code: 'CLIENT_REVISION', label: 'Client Revision' },
  ARTIST_RESUBMITTED: { code: 'ARTIST_RESUBMITTED', label: 'Artist Resubmitted' },
  ARTISTRESUBMITTED: { code: 'ARTIST_RESUBMITTED', label: 'Artist Resubmitted' },
  LEAD_ACCEPTED: { code: 'LEAD_ACCEPTED', label: 'Lead Accepted' },
  LEADACCEPTED: { code: 'LEAD_ACCEPTED', label: 'Lead Accepted' },
  APPROVED: { code: 'APPROVED', label: 'Client Approved' },
  CLIENT_APPROVED: { code: 'APPROVED', label: 'Client Approved' },
  CLIENTAPPROVED: { code: 'APPROVED', label: 'Client Approved' }
};

function resolveManualStatusOption(rawStatus) {
  const key = String(rawStatus || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
  return MANUAL_CLIENT_STATUS_OPTIONS[key] || null;
}

/**
 * Super Admin manual status update for Client Reviews rows.
 * Updates only ShotClientSubmission and records a complete audit trail row
 * in ShotClientSubmissionHistory without altering TaskMaster, TaskAssignment,
 * TaskReview, or TaskRework records.
 */
async function updateSubmissionStatus(submissionId, { status, remarks }, actorUserId) {
  const parsedId = parseInt(submissionId, 10);
  if (isNaN(parsedId) || parsedId <= 0) {
    throw createAppError(400, 'INVALID_SUBMISSION_ID', 'Invalid submissionId parameter.');
  }

  const target = resolveManualStatusOption(status);
  if (!target) {
    throw createAppError(
      400,
      'INVALID_STATUS',
      'Status must be Client Revision, Artist Resubmitted, Lead Accepted, or Client Approved.'
    );
  }

  const cleanRemarks = remarks !== undefined && remarks !== null ? String(remarks).trim() : '';
  if (target.code === 'CLIENT_REVISION' && !cleanRemarks) {
    throw createAppError(400, 'REMARKS_REQUIRED', 'Remarks are required when selecting Client Revision.');
  }

  const pool = await sql.connect(config);
  const transaction = new sql.Transaction(pool);
  await transaction.begin();

  try {
    const subRes = await new sql.Request(transaction)
      .input('SubmissionId', sql.BigInt, parsedId)
      .query(`
        SELECT s.*, sm.ShotCode, cm.ClientName
        FROM ShotClientSubmission s WITH (UPDLOCK, HOLDLOCK)
        INNER JOIN ShotMaster sm ON s.ShotID = sm.ShotId
        INNER JOIN ClientMaster cm ON s.ClientID = cm.ClientId
        WHERE s.SubmissionID = @SubmissionId AND ISNULL(s.IsDeleted, 0) = 0
      `);

    const sub = subRes.recordset?.[0];
    if (!sub) {
      throw createAppError(404, 'SUBMISSION_NOT_FOUND', 'Client submission not found.');
    }

    const fromStatus = sub.ClientStatus;
    if (fromStatus === target.code) {
      throw createAppError(
        400,
        'SAME_STATUS',
        `Submission ${sub.VersionLabel} is already in ${target.label} status.`
      );
    }

    let nextRevisionRound = Number(sub.RevisionRound || 0);
    if (target.code === 'CLIENT_REVISION' && fromStatus !== 'CLIENT_REVISION') {
      nextRevisionRound += 1;
    }

    const hasRemarks = Boolean(cleanRemarks);
    await new sql.Request(transaction)
      .input('SubmissionId', sql.BigInt, parsedId)
      .input('ClientStatus', sql.VarChar(30), target.code)
      .input('RevisionRound', sql.Int, nextRevisionRound)
      .input('ReviewedByUserId', sql.BigInt, actorUserId)
      .input('HasRemarks', sql.Bit, hasRemarks ? 1 : 0)
      .input('ClientFeedback', sql.NVarChar(2000), hasRemarks ? cleanRemarks.slice(0, 2000) : null)
      .query(`
        UPDATE ShotClientSubmission
        SET ClientStatus = @ClientStatus,
            RevisionRound = @RevisionRound,
            ClientReviewedDate = GETDATE(),
            ReviewedByUserID = @ReviewedByUserId,
            ClientFeedback = CASE WHEN @HasRemarks = 1 THEN @ClientFeedback ELSE ClientFeedback END,
            UpdatedAt = GETDATE()
        WHERE SubmissionID = @SubmissionId
      `);

    await new sql.Request(transaction)
      .input('SubmissionId', sql.BigInt, parsedId)
      .input('ShotId', sql.BigInt, sub.ShotID)
      .input('ActionType', sql.VarChar(50), 'STATUS_UPDATED')
      .input('FromStatus', sql.VarChar(30), fromStatus)
      .input('ToStatus', sql.VarChar(30), target.code)
      .input('ActorUserId', sql.BigInt, actorUserId)
      .input('Remarks', sql.NVarChar(2000), hasRemarks ? cleanRemarks.slice(0, 2000) : null)
      .query(`
        INSERT INTO ShotClientSubmissionHistory (
          SubmissionID, ShotID, ActionType, FromStatus, ToStatus, ActorUserID, Remarks, ActionDate
        )
        VALUES (
          @SubmissionId, @ShotId, @ActionType, @FromStatus, @ToStatus, @ActorUserId, @Remarks, GETDATE()
        )
      `);

    await transaction.commit();
    return await getSubmissionHistory(parsedId);
  } catch (err) {
    try { await transaction.rollback(); } catch {}
    throw err;
  }
}

async function softDeleteSubmission(submissionId, reason, actorUserId) {
  const parsedId = parseInt(submissionId, 10);
  if (isNaN(parsedId) || parsedId <= 0) {
    throw createAppError(400, 'INVALID_SUBMISSION_ID', 'Invalid submissionId parameter.');
  }
  const pool = await sql.connect(config);
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const subRes = await new sql.Request(transaction)
      .input('SubmissionId', sql.BigInt, parsedId)
      .query(`SELECT TOP 1 * FROM ShotClientSubmission WITH (UPDLOCK, HOLDLOCK) WHERE SubmissionID = @SubmissionId AND ISNULL(IsDeleted, 0) = 0`);
    const sub = subRes.recordset?.[0];
    if (!sub) {
      throw createAppError(404, 'SUBMISSION_NOT_FOUND', 'Client submission not found.');
    }

    await new sql.Request(transaction)
      .input('SubmissionId', sql.BigInt, parsedId)
      .query(`UPDATE ShotClientSubmission SET IsDeleted = 1, UpdatedAt = GETDATE() WHERE SubmissionID = @SubmissionId`);

    await new sql.Request(transaction)
      .input('SubmissionId', sql.BigInt, parsedId)
      .input('ShotId', sql.BigInt, sub.ShotID)
      .input('FromStatus', sql.VarChar(30), sub.ClientStatus)
      .input('ToStatus', sql.VarChar(30), sub.ClientStatus)
      .input('ActorUserId', sql.BigInt, actorUserId)
      .input('Remarks', sql.NVarChar(2000), reason ? `Soft deleted: ${String(reason).trim()}` : 'Submission soft deleted by Super Admin')
      .query(`
        INSERT INTO ShotClientSubmissionHistory (
          SubmissionID, ShotID, ActionType, FromStatus, ToStatus, ActorUserID, Remarks, ActionDate
        )
        VALUES (@SubmissionId, @ShotId, 'SOFT_DELETED', @FromStatus, @ToStatus, @ActorUserId, @Remarks, GETDATE())
      `);

    await transaction.commit();
    return { success: true, message: 'Submission soft-deleted cleanly.', submissionId: parsedId };
  } catch (err) {
    try { await transaction.rollback(); } catch {}
    throw err;
  }
}

// =======================================
// 4. SHARED CLIENT WORKFLOW REPORTING SQL
// =======================================

/**
 * Computes consistent unique-shot Client Workflow summary metrics.
 * Used identically by Dashboard Section C and GET /api/reports/client-workflow.
 */
async function getClientWorkflowSummary(pool, { projectId, stageId, clientId, dateRange, startDate, endDate } = {}) {
  const hasSchema = await hasClientSubmissionSchema(pool);
  if (!hasSchema) {
    return {
      schemaSupported: false,
      clientSentShots: null,
      clientReviewPending: null,
      clientApprovedShots: null,
      clientKbs: 0,
      totalSubmissions: 0,
      byStage: [],
      byClient: []
    };
  }

  const dw = resolveClientWorkflowDateRange({ dateRange, startDate, endDate });
  const buildReq = () => {
    const r = pool.request();
    if (projectId && projectId !== 'all') {
      const pid = parseInt(projectId, 10);
      if (!isNaN(pid) && pid > 0) r.input('ProjectId', sql.BigInt, pid);
    }
    if (stageId && stageId !== 'all') {
      const sid = parseInt(stageId, 10);
      if (!isNaN(sid) && sid > 0) r.input('StageId', sql.BigInt, sid);
    }
    if (clientId && clientId !== 'all') {
      const cid = parseInt(clientId, 10);
      if (!isNaN(cid) && cid > 0) r.input('ClientId', sql.BigInt, cid);
    }
    if (dw.hasDateFilter) {
      r.input('StartDTStr', sql.VarChar(30), dw.startDT);
      r.input('EndDTStr', sql.VarChar(30), dw.endDT);
    }
    return r;
  };

  const where = ['ISNULL(s.IsDeleted, 0) = 0'];
  if (projectId && projectId !== 'all' && !isNaN(parseInt(projectId, 10))) where.push('s.ProjectID = @ProjectId');
  if (stageId && stageId !== 'all' && !isNaN(parseInt(stageId, 10))) where.push('s.WorkflowStageID = @StageId');
  if (clientId && clientId !== 'all' && !isNaN(parseInt(clientId, 10))) where.push('s.ClientID = @ClientId');
  if (dw.hasDateFilter) where.push('s.SentDate >= CAST(@StartDTStr AS DATETIME2) AND s.SentDate <= CAST(@EndDTStr AS DATETIME2)');
  const whereSql = where.join(' AND ');

  const [overallRes, stageRes, clientRes] = await Promise.all([
    buildReq().query(`
      ;WITH FilteredSub AS (
        SELECT
          s.SubmissionID,
          s.ShotID,
          s.WorkflowStageID,
          s.ClientID,
          s.ClientStatus,
          ROW_NUMBER() OVER (PARTITION BY s.ShotID ORDER BY s.SentDate DESC, s.SubmissionID DESC) AS ShotRN
        FROM ShotClientSubmission s
        WHERE ${whereSql}
      )
      SELECT
        COUNT(*) AS totalSubmissions,
        COUNT(DISTINCT ShotID) AS clientSentShots,
        COUNT(DISTINCT CASE WHEN ShotRN = 1 AND ClientStatus IN ('SENT', 'REVIEW_PENDING', 'ARTIST_RESUBMITTED', 'LEAD_ACCEPTED') THEN ShotID END) AS clientReviewPending,
        COUNT(DISTINCT CASE WHEN ShotRN = 1 AND ClientStatus = 'APPROVED' THEN ShotID END) AS clientApprovedShots,
        COUNT(DISTINCT CASE WHEN ClientStatus = 'CLIENT_REVISION' THEN SubmissionID END) AS clientKbs
      FROM FilteredSub
    `),
    buildReq().query(`
      ;WITH FilteredStageSub AS (
        SELECT
          s.SubmissionID,
          s.ShotID,
          s.WorkflowStageID,
          s.ClientStatus,
          ROW_NUMBER() OVER (PARTITION BY s.WorkflowStageID, s.ShotID ORDER BY s.SentDate DESC, s.SubmissionID DESC) AS StageShotRN
        FROM ShotClientSubmission s
        WHERE ${whereSql}
      )
      SELECT
        w.StageId AS stageId,
        w.StageName AS stageName,
        COUNT(DISTINCT fs.ShotID) AS clientSentShots,
        COUNT(DISTINCT CASE WHEN fs.StageShotRN = 1 AND fs.ClientStatus IN ('SENT', 'REVIEW_PENDING', 'ARTIST_RESUBMITTED', 'LEAD_ACCEPTED') THEN fs.ShotID END) AS clientReviewPending,
        COUNT(DISTINCT CASE WHEN fs.StageShotRN = 1 AND fs.ClientStatus = 'APPROVED' THEN fs.ShotID END) AS clientApprovedShots,
        COUNT(DISTINCT CASE WHEN fs.ClientStatus = 'CLIENT_REVISION' THEN fs.SubmissionID END) AS clientKbs
      FROM WorkflowStageMaster w
      LEFT JOIN FilteredStageSub fs ON w.StageId = fs.WorkflowStageID
      ${(stageId && stageId !== 'all' && !isNaN(parseInt(stageId, 10))) ? 'WHERE w.StageId = @StageId' : ''}
      GROUP BY w.StageId, w.StageName, w.StageOrder
      ORDER BY ISNULL(w.StageOrder, w.StageId) ASC, w.StageId ASC
    `),
    buildReq().query(`
      ;WITH FilteredClientSub AS (
        SELECT
          s.SubmissionID,
          s.ShotID,
          s.ClientID,
          s.ClientStatus,
          ROW_NUMBER() OVER (PARTITION BY s.ClientID, s.ShotID ORDER BY s.SentDate DESC, s.SubmissionID DESC) AS ClientShotRN
        FROM ShotClientSubmission s
        WHERE ${whereSql}
      )
      SELECT
        c.ClientId AS clientId,
        c.ClientName AS clientName,
        COUNT(DISTINCT fc.ShotID) AS clientSentShots,
        COUNT(DISTINCT CASE WHEN fc.ClientShotRN = 1 AND fc.ClientStatus IN ('SENT', 'REVIEW_PENDING', 'ARTIST_RESUBMITTED', 'LEAD_ACCEPTED') THEN fc.ShotID END) AS clientReviewPending,
        COUNT(DISTINCT CASE WHEN fc.ClientShotRN = 1 AND fc.ClientStatus = 'APPROVED' THEN fc.ShotID END) AS clientApprovedShots,
        COUNT(DISTINCT CASE WHEN fc.ClientStatus = 'CLIENT_REVISION' THEN fc.SubmissionID END) AS clientKbs
      FROM ClientMaster c
      LEFT JOIN FilteredClientSub fc ON c.ClientId = fc.ClientID
      WHERE ISNULL(c.IsActive, 1) = 1 OR fc.SubmissionID IS NOT NULL
      GROUP BY c.ClientId, c.ClientName
      ORDER BY c.ClientName ASC
    `)
  ]);

  const ov = overallRes.recordset?.[0] || {};
  return {
    schemaSupported: true,
    totalSubmissions: Number(ov.totalSubmissions || 0),
    clientSentShots: Number(ov.clientSentShots || 0),
    clientReviewPending: Number(ov.clientReviewPending || 0),
    clientApprovedShots: Number(ov.clientApprovedShots || 0),
    clientKbs: Number(ov.clientKbs || 0),
    byStage: (stageRes.recordset || []).map((r) => ({
      stageId: Number(r.stageId),
      stageName: r.stageName,
      clientSentShots: Number(r.clientSentShots || 0),
      clientReviewPending: Number(r.clientReviewPending || 0),
      clientApprovedShots: Number(r.clientApprovedShots || 0),
      clientKbs: Number(r.clientKbs || 0)
    })),
    byClient: (clientRes.recordset || []).map((r) => ({
      clientId: Number(r.clientId),
      clientName: r.clientName,
      clientSentShots: Number(r.clientSentShots || 0),
      clientReviewPending: Number(r.clientReviewPending || 0),
      clientApprovedShots: Number(r.clientApprovedShots || 0),
      clientKbs: Number(r.clientKbs || 0)
    }))
  };
}

module.exports = {
  assertStrictSuperAdmin,
  listClients,
  getClientDetails,
  createClient,
  updateClient,
  getEligibleShots,
  createClientDeliveries,
  listClientDeliveries,
  getSubmissionHistory,
  listClientReviews,
  recordClientDecision,
  updateSubmissionStatus,
  softDeleteSubmission,
  getClientWorkflowSummary
};
