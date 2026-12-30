const { sql, config } = require('../config/db');
const {
  WORKFLOW_STATES,
  VALID_WORKFLOW_CODES,
  getWorkflowLabel,
  coarseStatusIdToDefaultWorkflow,
  workflowStatusToCoarseStatusId,
  resolveEffectiveAssignmentWorkflow,
  syncTaskWorkflowInTx,
  recordWorkflowAuditInTx
} = require('../utils/taskWorkflowHelper');
const { createNotification } = require('../utils/historyHelper');
const { closeActiveWorkStatusInTx } = require('./workStatusService');
const { enforceDailyWorkLimitInTx } = require('./dailyWorkLimitService');

function createAppError(statusCode, code, message, extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

const LEAD_ROLE_NAMES = new Set(['Team Lead', 'Lead', 'Department Supervisor']);
const PRODUCTION_ROLE_NAMES = new Set(['Super Admin', 'Production Head', 'Project Manager']);
const SUPERVISOR_QC_ROLE_NAMES = new Set(['Super Admin', 'Production Head', 'QC Artist']);

async function getUserRoleContext(pool, reqUser) {
  if (!reqUser || !reqUser.userId) {
    throw createAppError(401, 'UNAUTHORIZED', 'Authentication required.');
  }
  const res = await pool.request()
    .input('UserId', sql.BigInt, parseInt(reqUser.userId, 10))
    .query(`
      SELECT TOP 1
        u.UserId, u.FullName, u.Email, u.IsActive, u.RoleId,
        r.RoleName, u.HomeDepartmentId, d.DepartmentName
      FROM UserMaster u
      INNER JOIN RoleMaster r ON u.RoleId = r.RoleId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      WHERE u.UserId = @UserId
    `);
  const row = res.recordset?.[0];
  if (!row || !Boolean(row.IsActive)) {
    throw createAppError(403, 'FORBIDDEN', 'Active user account required.');
  }

  const roleName = row.RoleName;
  const permissions = Array.isArray(reqUser.permissions) ? reqUser.permissions : [];
  const deptName = (row.DepartmentName || '').trim().toLowerCase();
  const deptId = row.HomeDepartmentId ? Number(row.HomeDepartmentId) : null;
  let stageId = null;
  if (deptId === 9 || deptName === 'roto') stageId = 1;
  else if (deptId === 10 || deptName === 'paint') stageId = 2;
  else if (deptId === 11 || deptName === 'comp' || deptName === 'compositing') stageId = 3;
  else if (deptId === 12 || deptName === 'cg') stageId = 4;

  const isSuperAdmin = roleName === 'Super Admin';
  const isProduction = PRODUCTION_ROLE_NAMES.has(roleName);
  // Mandatory correction #6: Team Lead must NEVER implicitly receive QC approval rights.
  const isTeamLeadOnly = roleName === 'Team Lead' || roleName === 'Lead';
  const isLead = LEAD_ROLE_NAMES.has(roleName) || isSuperAdmin;
  const isSupervisorQc = !isTeamLeadOnly && (
    SUPERVISOR_QC_ROLE_NAMES.has(roleName) || permissions.includes('workspace.qc')
  );
  const isArtist = roleName === 'Artist';

  return {
    userId: Number(row.UserId),
    fullName: row.FullName,
    roleName,
    permissions,
    deptId,
    deptName: row.DepartmentName || 'General',
    stageId,
    isSuperAdmin,
    isProduction,
    isLead,
    isSupervisorQc,
    isArtist
  };
}

async function closeAssignmentTimeLogsInTx(transaction, taskId, userId = null) {
  const req = new sql.Request(transaction).input('TaskId', sql.BigInt, taskId);
  let userFilter = '';
  if (userId) {
    req.input('UserId', sql.BigInt, userId);
    userFilter = 'AND UserID = @UserId';
  }
  await req.query(`
    DECLARE @Now DATETIME2 = GETDATE();
    UPDATE TimeLog
    SET EndTime = @Now,
        HoursWorked = CASE
          WHEN DATEDIFF(SECOND, StartTime, @Now) <= 0 THEN 0.00
          WHEN CAST(DATEDIFF(SECOND, StartTime, @Now) AS DECIMAL(10,2)) / 3600.00 < 0.01 THEN 0.01
          ELSE ROUND(CAST(DATEDIFF(SECOND, StartTime, @Now) AS DECIMAL(10,2)) / 3600.00, 2)
        END
    WHERE TaskID = @TaskId ${userFilter} AND EndTime IS NULL;
  `);
}

async function acquireArtistLockInTx(transaction, userId) {
  const lockRes = await new sql.Request(transaction)
    .input('Resource', sql.NVarChar(100), `TIMELOG_USER_${userId}`)
    .query(`
      DECLARE @LockResult INT;
      EXEC @LockResult = sp_getapplock
        @Resource = @Resource,
        @LockMode = 'Exclusive',
        @LockOwner = 'Transaction',
        @LockTimeout = 5000;
      SELECT @LockResult AS lockResult;
    `);
  if ((lockRes.recordset?.[0]?.lockResult ?? -1) < 0) {
    throw createAppError(409, 'CONCURRENT_TIMER_LOCK', 'Concurrent timer operation in progress. Please retry.');
  }
}

function incrementVersionLabel(latestVersion) {
  if (!latestVersion) return 'v001';
  const match = String(latestVersion).trim().match(/^(.*?)(\d+)$/);
  if (!match) return `${latestVersion}_v2`;
  const nextNum = parseInt(match[2], 10) + 1;
  return `${match[1]}${String(nextNum).padStart(match[2].length, '0')}`;
}

/**
 * Computes available actions for a Review Queue row strictly for the current user role.
 */
function computeAvailableActions(row, userCtx) {
  const wf = row.workflowStatus;
  if (!wf || wf === 'OMIT') return [];

  const actions = [];
  const isOwner = Number(row.assignedUserId) === userCtx.userId;

  // Artist actions
  if (isOwner) {
    if (wf === 'READY_TO_START') actions.push('START_WORK');
    if (wf === 'LEAD_KB' || wf === 'SUP_KB' || wf === 'CLIENT_KB') {
      actions.push('RESPOND_CORRECTION');
      actions.push('SUBMIT_LEAD_REVIEW');
    }
    if (wf === 'IN_PROGRESS') actions.push('SUBMIT_LEAD_REVIEW');
  }

  // Lead actions (scoped strictly to department stage unless Super Admin)
  const leadStageMatch = userCtx.isSuperAdmin || (userCtx.stageId && Number(userCtx.stageId) === Number(row.stageId));
  if (userCtx.isLead && leadStageMatch && wf === 'LEAD_REVIEW') {
    actions.push('APPROVE_TO_SUP');
    actions.push('SEND_LEAD_KB');
  }

  // Supervisor / QC actions (NEVER Team Lead)
  if (userCtx.isSupervisorQc && wf === 'SUP_REVIEW') {
    actions.push('INTERNAL_APPROVE');
    actions.push('SEND_SUP_KB');
  }

  // Production actions
  if (userCtx.isProduction) {
    if (wf === 'HOLD' || wf === 'INTERNAL_HOLD') {
      actions.push('RESUME_HOLD');
    } else if (wf !== 'FINAL_APPROVE') {
      actions.push('HOLD');
      actions.push('INTERNAL_HOLD');
      actions.push('OMIT');
    }
    if (wf === 'INTERNAL_APPROVE') actions.push('SEND_TO_CLIENT');
    if (wf === 'CLIENT_REVIEW_PENDING') {
      actions.push('RECORD_CLIENT_KB');
      actions.push('RECORD_CLIENT_APPROVAL');
    }
  }

  return actions;
}

/**
 * Unified Review Queue listing across all 13 workflow statuses.
 */
async function getUnifiedReviewQueue({ stageFilter, deptStageId, projectId, search } = {}, reqUser) {
  const pool = await sql.connect(config);
  const userCtx = await getUserRoleContext(pool, reqUser);
  const req = pool.request();

  const where = [
    '(t.IsActive = 1 OR t.IsActive IS NULL)',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)'
  ];

  // Role scoping:
  // - Artist sees own assignments only
  // - Team Lead sees own department only
  // - QC Artist / Production Head / Project Manager / Super Admin see studio-wide (optionally filtered)
  if (userCtx.isArtist) {
    req.input('AuthUserId', sql.BigInt, userCtx.userId);
    where.push('ta.UserID = @AuthUserId');
  } else if (!userCtx.isProduction && !userCtx.isSupervisorQc && userCtx.isLead) {
    if (!userCtx.stageId) {
      return {
        success: true,
        count: 0,
        items: [],
        tasks: [],
        roleContext: { roleName: userCtx.roleName, isLead: true, isSupervisorQc: false, isProduction: false, isArtist: false, stageId: null }
      };
    }
    req.input('LeadStageId', sql.BigInt, userCtx.stageId);
    where.push('t.WorkflowStageID = @LeadStageId');
  } else if (deptStageId && deptStageId !== 'all') {
    const sid = parseInt(deptStageId, 10);
    if (!isNaN(sid) && sid > 0) {
      req.input('DeptStageId', sql.BigInt, sid);
      where.push('t.WorkflowStageID = @DeptStageId');
    }
  }

  if (projectId && projectId !== 'all') {
    const pid = parseInt(projectId, 10);
    if (!isNaN(pid) && pid > 0) {
      req.input('ProjectId', sql.BigInt, pid);
      where.push('pm.ProjectId = @ProjectId');
    }
  }

  if (search && String(search).trim()) {
    req.input('Search', sql.NVarChar(150), `%${String(search).trim()}%`);
    where.push(`(t.TaskCode LIKE @Search OR sm.ShotCode LIKE @Search OR u.FullName LIKE @Search OR pm.ProjectName LIKE @Search)`);
  }

  const wfExpr = `
    COALESCE(
      NULLIF(UPPER(LTRIM(RTRIM(ta.WorkflowStatus))), ''),
      CASE ta.StatusID
        WHEN 1 THEN 'READY_TO_START'
        WHEN 2 THEN 'IN_PROGRESS'
        WHEN 3 THEN 'LEAD_REVIEW'
        WHEN 4 THEN 'INTERNAL_APPROVE'
        WHEN 5 THEN 'LEAD_KB'
        ELSE 'READY_TO_START'
      END
    )
  `;

  if (stageFilter && stageFilter !== 'all') {
    const normFilter = String(stageFilter).trim().toUpperCase();
    if (normFilter === 'ACTIVE_REVIEW') {
      where.push(`${wfExpr} IN ('LEAD_REVIEW', 'SUP_REVIEW', 'CLIENT_REVIEW_PENDING')`);
    } else if (VALID_WORKFLOW_CODES.has(normFilter)) {
      req.input('WorkflowStatusFilter', sql.VarChar(40), normFilter);
      where.push(`${wfExpr} = @WorkflowStatusFilter`);
    }
  } else {
    // Default view hides OMIT unless explicitly filtered
    where.push(`${wfExpr} <> 'OMIT'`);
  }

  const res = await req.query(`
    SELECT
      ta.AssignmentID AS assignmentId,
      ta.AssignmentID AS reviewId,
      t.TaskID AS taskId,
      t.TaskCode AS taskCode,
      t.TaskName AS taskName,
      sm.ShotId AS shotId,
      sm.ShotCode AS shotCode,
      pm.ProjectId AS projectId,
      pm.ProjectCode AS projectCode,
      pm.ProjectName AS projectName,
      w.StageId AS stageId,
      w.StageName AS stageName,
      ta.UserID AS assignedUserId,
      u.FullName AS assignedArtistName,
      u.Email AS assignedArtistEmail,
      leadU.UserId AS assignedLeadId,
      leadU.FullName AS assignedLeadName,
      ta.StatusID AS coarseStatusId,
      (${wfExpr}) AS workflowStatus,
      ta.PreviousWorkflowStatus AS previousWorkflowStatus,
      COALESCE(ta.HoldReason, t.HoldReason) AS holdReason,
      COALESCE(ta.OmitReason, t.OmitReason) AS omitReason,
      t.WorkflowStatus AS taskWorkflowStatus,
      ISNULL(t.EstimatedHours, 0) AS estimatedHours,
      ROUND(ISNULL(t.EstimatedHours, 0) / 8.0, 2) AS estimatedBid,
      ISNULL(ta.TargetHours, 0) AS targetHours,
      ROUND(ISNULL(ta.TargetHours, 0) / 8.0, 2) AS targetBid,
      ISNULL(tl.ActualWorkedHours, 0.00) AS actualWorkedHours,
      ROUND(ISNULL(tl.ActualWorkedHours, 0.00) / 8.0, 2) AS actualWorkedBid,
      latestRev.ReviewID AS latestReviewId,
      latestRev.ReviewDate AS latestReviewDate,
      latestRev.ReviewStatus AS latestReviewStatus,
      latestRev.ReviewStage AS latestReviewStage,
      latestRev.Remarks AS latestReviewRemarks,
      latestRev.ReviewerName AS latestReviewerName,
      ISNULL(kbStats.LeadKBCount, 0) AS leadKbCount,
      ISNULL(kbStats.SupKBCount, 0) AS supKbCount,
      ISNULL(kbStats.LegacyInternalKBCount, 0) AS legacyInternalKbCount,
      ISNULL(kbStats.LeadKBCount, 0) + ISNULL(kbStats.SupKBCount, 0) + ISNULL(kbStats.LegacyInternalKBCount, 0) AS internalKbCount,
      ISNULL(kbStats.ClientKBCount, 0) AS clientKbCount,
      sub.SubmissionID AS latestClientSubmissionId,
      sub.VersionLabel AS latestClientVersion,
      sub.ClientStatus AS latestClientStatus,
      sub.ClientName AS latestClientName,
      sub.DeliveryReference AS latestDeliveryReference,
      sub.ClientFeedback AS latestClientFeedback,
      sub.SentDate AS latestClientSentDate,
      (SELECT COUNT(*) FROM TaskAssignment taCnt WHERE taCnt.TaskID = t.TaskID) AS taskAssignmentCount
    FROM TaskAssignment ta
    INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
    INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
    LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
    LEFT JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
    INNER JOIN UserMaster u ON ta.UserID = u.UserId
    LEFT JOIN UserMaster leadU ON ta.AssignedBy = leadU.UserId
    OUTER APPLY (
      SELECT TOP 1
        tr.ReviewID, tr.ReviewDate, tr.ReviewStatus, tr.ReviewStage, tr.Remarks,
        rvu.FullName AS ReviewerName
      FROM TaskReview tr
      LEFT JOIN UserMaster rvu ON tr.ReviewerID = rvu.UserId
      WHERE tr.TaskID = t.TaskID
        AND (tr.AssignmentID = ta.AssignmentID OR tr.AssignmentID IS NULL)
      ORDER BY CASE WHEN tr.AssignmentID = ta.AssignmentID THEN 0 ELSE 1 END ASC, tr.ReviewDate DESC, tr.ReviewID DESC
    ) latestRev
    OUTER APPLY (
      SELECT
        SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND rw.KBSource = 'LEAD' THEN 1 ELSE 0 END) AS LeadKBCount,
        SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND rw.KBSource = 'SUPERVISOR' THEN 1 ELSE 0 END) AS SupKBCount,
        SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND rw.KBSource IS NULL AND (rw.ReviewID IS NOT NULL OR ISNULL(rw.Reason, '') <> 'Client Revision') THEN 1 ELSE 0 END) AS LegacyInternalKBCount,
        SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND (rw.KBSource = 'CLIENT' OR (rw.KBSource IS NULL AND rw.ReviewID IS NULL AND rw.Reason = 'Client Revision')) THEN 1 ELSE 0 END) AS ClientKBCount
      FROM TaskRework rw
      WHERE rw.TaskID = t.TaskID
        AND (rw.AssignmentID = ta.AssignmentID OR (rw.AssignmentID IS NULL AND rw.AssignedToUserID = ta.UserID))
    ) kbStats
    OUTER APPLY (
      SELECT
        ROUND(SUM(
          CASE
            WHEN EndTime IS NOT NULL THEN HoursWorked
            ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
          END
        ), 2) AS ActualWorkedHours
      FROM TimeLog
      WHERE TaskID = ta.TaskID AND UserID = ta.UserID
    ) tl
    OUTER APPLY (
      SELECT TOP 1
        s.SubmissionID, s.VersionLabel, s.ClientStatus, c.ClientName, s.DeliveryReference, s.ClientFeedback, s.SentDate
      FROM ShotClientSubmission s
      INNER JOIN ClientMaster c ON s.ClientID = c.ClientId
      WHERE s.ShotID = sm.ShotId AND s.WorkflowStageID = t.WorkflowStageID AND ISNULL(s.IsDeleted, 0) = 0
      ORDER BY s.SentDate DESC, s.SubmissionID DESC
    ) sub
    WHERE ${where.join(' AND ')}
    ORDER BY
      CASE (${wfExpr})
        WHEN 'CLIENT_KB' THEN 1
        WHEN 'SUP_KB' THEN 2
        WHEN 'LEAD_KB' THEN 3
        WHEN 'SUP_REVIEW' THEN 4
        WHEN 'LEAD_REVIEW' THEN 5
        WHEN 'IN_PROGRESS' THEN 6
        WHEN 'READY_TO_START' THEN 7
        WHEN 'INTERNAL_APPROVE' THEN 8
        WHEN 'CLIENT_REVIEW_PENDING' THEN 9
        WHEN 'HOLD' THEN 10
        WHEN 'INTERNAL_HOLD' THEN 11
        WHEN 'FINAL_APPROVE' THEN 12
        ELSE 13
      END ASC,
      ISNULL(latestRev.ReviewDate, ta.AssignedDate) DESC,
      ta.AssignmentID DESC
  `);

  const maskBid = userCtx.roleName === 'Artist' || userCtx.roleName === 'QC Artist';
  const items = (res.recordset || []).map((row) => {
    const cleanRow = {
      ...row,
      assignmentId: Number(row.assignmentId),
      reviewId: Number(row.reviewId),
      taskId: Number(row.taskId),
      shotId: Number(row.shotId),
      projectId: Number(row.projectId),
      stageId: Number(row.stageId),
      assignedUserId: Number(row.assignedUserId),
      assignedLeadId: row.assignedLeadId ? Number(row.assignedLeadId) : null,
      coarseStatusId: Number(row.coarseStatusId || 1),
      workflowStatus: row.workflowStatus,
      workflowStatusLabel: getWorkflowLabel(row.workflowStatus),
      estimatedHours: maskBid ? null : Number(row.estimatedHours || 0),
      estimatedBid: maskBid ? null : Number(row.estimatedBid || 0),
      targetHours: Number(row.targetHours || 0),
      targetBid: Number(row.targetBid || 0),
      actualWorkedHours: Number(row.actualWorkedHours || 0),
      actualWorkedBid: Number(row.actualWorkedBid || 0),
      leadKbCount: Number(row.leadKbCount || 0),
      supKbCount: Number(row.supKbCount || 0),
      legacyInternalKbCount: Number(row.legacyInternalKbCount || 0),
      internalKbCount: Number(row.internalKbCount || 0),
      clientKbCount: Number(row.clientKbCount || 0),
      submissionDate: row.latestReviewDate,
      submissionRemarks: row.latestReviewRemarks,
      taskAssignmentCount: Number(row.taskAssignmentCount || 1),
      latestClientSubmission: row.latestClientSubmissionId ? {
        submissionId: Number(row.latestClientSubmissionId),
        versionLabel: row.latestClientVersion,
        clientStatus: row.latestClientStatus,
        clientName: row.latestClientName,
        deliveryReference: row.latestDeliveryReference || '',
        clientFeedback: row.latestClientFeedback || '',
        sentDate: row.latestClientSentDate
      } : null
    };
    cleanRow.availableActions = computeAvailableActions(cleanRow, userCtx);
    return cleanRow;
  });

  return {
    success: true,
    count: items.length,
    items,
    tasks: items, // backward compatibility for existing UI consumers
    department: userCtx.deptName,
    stageId: userCtx.stageId,
    isStudioManagement: userCtx.isProduction || userCtx.isSupervisorQc,
    roleContext: {
      userId: userCtx.userId,
      fullName: userCtx.fullName,
      roleName: userCtx.roleName,
      isArtist: userCtx.isArtist,
      isLead: userCtx.isLead,
      isSupervisorQc: userCtx.isSupervisorQc,
      isProduction: userCtx.isProduction,
      stageId: userCtx.stageId
    }
  };
}

/**
 * Executes a strict, transactionally locked workflow transition on an assignment (and synced task).
 */
async function performWorkflowTransition(payload, reqUser) {
  const {
    action,
    assignmentId,
    taskId,
    targetAssignmentIds,
    reason,
    remarks,
    rating,
    clientId,
    versionLabel,
    deliveryReference,
    startTimer = false
  } = payload || {};

  const normAction = String(action || '').trim().toUpperCase();
  if (!normAction) {
    throw createAppError(400, 'ACTION_REQUIRED', 'Workflow action is required.');
  }

  const pool = await sql.connect(config);
  const userCtx = await getUserRoleContext(pool, reqUser);
  const transaction = new sql.Transaction(pool);
  await transaction.begin();

  try {
    // 1. Resolve & lock target assignment + task
    let primaryAssign = null;
    if (assignmentId) {
      const aRes = await new sql.Request(transaction)
        .input('AssignmentId', sql.BigInt, parseInt(assignmentId, 10))
        .query(`
          SELECT
            ta.AssignmentID, ta.TaskID, ta.UserID, ta.AssignedBy, ta.StatusID,
            ta.WorkflowStatus, ta.PreviousWorkflowStatus, ta.HoldReason, ta.OmitReason,
            t.TaskCode, t.ShotID, t.WorkflowStageID, t.StatusID AS TaskStatusID, t.WorkflowStatus AS TaskWorkflowStatus,
            sm.ShotCode, pm.ProjectId, pm.ProjectCode, w.StageName
          FROM TaskAssignment ta WITH (UPDLOCK, HOLDLOCK)
          INNER JOIN TaskMaster t WITH (UPDLOCK, HOLDLOCK) ON ta.TaskID = t.TaskID
          INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
          LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
          LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
          LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
          LEFT JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
          WHERE ta.AssignmentID = @AssignmentId AND (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
        `);
      primaryAssign = aRes.recordset?.[0] || null;
      if (!primaryAssign) {
        throw createAppError(404, 'ASSIGNMENT_NOT_FOUND', `Assignment ${assignmentId} not found.`);
      }
    } else if (taskId) {
      const tRes = await new sql.Request(transaction)
        .input('TaskId', sql.BigInt, parseInt(taskId, 10))
        .query(`
          SELECT
            ta.AssignmentID, ta.TaskID, ta.UserID, ta.AssignedBy, ta.StatusID,
            ta.WorkflowStatus, ta.PreviousWorkflowStatus, ta.HoldReason, ta.OmitReason,
            t.TaskCode, t.ShotID, t.WorkflowStageID, t.StatusID AS TaskStatusID, t.WorkflowStatus AS TaskWorkflowStatus,
            sm.ShotCode, pm.ProjectId, pm.ProjectCode, w.StageName
          FROM TaskMaster t WITH (UPDLOCK, HOLDLOCK)
          LEFT JOIN TaskAssignment ta WITH (UPDLOCK, HOLDLOCK) ON ta.TaskID = t.TaskID
          INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
          LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
          LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
          LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
          LEFT JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
          WHERE t.TaskID = @TaskId AND (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
          ORDER BY CASE WHEN ta.UserID = ${userCtx.userId} THEN 0 ELSE 1 END, ta.AssignmentID ASC
        `);
      if (!tRes.recordset?.length) {
        throw createAppError(404, 'TASK_NOT_FOUND', `Task ${taskId} not found or inactive.`);
      }
      primaryAssign = tRes.recordset[0];
    } else {
      throw createAppError(400, 'TARGET_REQUIRED', 'assignmentId or taskId is required.');
    }

    const resolvedTaskId = Number(primaryAssign.TaskID);
    const allTaskAssignsRes = await new sql.Request(transaction)
      .input('TaskId', sql.BigInt, resolvedTaskId)
      .query(`SELECT AssignmentID, TaskID, UserID, AssignedBy, StatusID, WorkflowStatus, PreviousWorkflowStatus FROM TaskAssignment WITH (UPDLOCK, HOLDLOCK) WHERE TaskID = @TaskId ORDER BY AssignmentID ASC`);
    const allTaskAssigns = allTaskAssignsRes.recordset || [];

    const currAssignId = primaryAssign.AssignmentID ? Number(primaryAssign.AssignmentID) : null;
    const currArtistUserId = primaryAssign.UserID ? Number(primaryAssign.UserID) : null;
    const currWf = currAssignId ? resolveEffectiveAssignmentWorkflow(primaryAssign) : (primaryAssign.TaskWorkflowStatus || coarseStatusIdToDefaultWorkflow(primaryAssign.TaskStatusID));
    const cleanReason = reason ? String(reason).trim() : '';
    const cleanRemarks = remarks ? String(remarks).trim() : '';

    const setAssignmentStatus = async (aid, wfCode, coarseId, opts = {}) => {
      await new sql.Request(transaction)
        .input('Aid', sql.BigInt, aid)
        .input('Wf', sql.VarChar(40), wfCode)
        .input('CoarseId', sql.BigInt, coarseId)
        .input('PrevWf', sql.VarChar(40), opts.previousWorkflowStatus !== undefined ? opts.previousWorkflowStatus : null)
        .input('HoldReason', sql.NVarChar(1000), opts.holdReason !== undefined ? opts.holdReason : null)
        .input('OmitReason', sql.NVarChar(1000), opts.omitReason !== undefined ? opts.omitReason : null)
        .input('By', sql.BigInt, userCtx.userId)
        .query(`
          UPDATE TaskAssignment
          SET StatusID = @CoarseId,
              WorkflowStatus = @Wf,
              PreviousWorkflowStatus = @PrevWf,
              HoldReason = @HoldReason,
              OmitReason = @OmitReason,
              WorkflowUpdatedBy = @By,
              WorkflowUpdatedAt = GETDATE()
          WHERE AssignmentID = @Aid
        `);
    };

    const calcNextReworkRound = async () => {
      const rr = await new sql.Request(transaction)
        .input('TaskId', sql.BigInt, resolvedTaskId)
        .query(`SELECT ISNULL(MAX(ReworkRound), 0) + 1 AS NextRound FROM TaskRework WHERE TaskID = @TaskId`);
      return Number(rr.recordset[0].NextRound || 1);
    };

    const calcAssignmentWorkedMins = async (uid) => {
      if (!uid) return 0;
      const mr = await new sql.Request(transaction)
        .input('TaskId', sql.BigInt, resolvedTaskId)
        .input('UserId', sql.BigInt, uid)
        .query(`
          SELECT CAST(ISNULL(SUM(
            CASE WHEN EndTime IS NOT NULL THEN HoursWorked * 60.0 ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 60.0 END
          ), 0) AS INT) AS Mins
          FROM TimeLog WHERE TaskID = @TaskId AND UserID = @UserId
        `);
      return Number(mr.recordset[0].Mins || 0);
    };

    let reviewIdCreated = null;
    let reworkIdCreated = null;
    let submissionIdRef = null;
    let finalNewWf = currWf;

    // 2. Dispatch exact validated workflow action
    if (normAction === 'START_WORK' || normAction === 'RESPOND_CORRECTION') {
      if (!currAssignId || currArtistUserId !== userCtx.userId) {
        throw createAppError(403, 'FORBIDDEN', 'Only the assigned artist can start work or respond to corrections on this assignment.');
      }
      const allowedFrom = normAction === 'START_WORK'
        ? ['READY_TO_START', 'LEAD_KB', 'SUP_KB', 'CLIENT_KB']
        : ['LEAD_KB', 'SUP_KB', 'CLIENT_KB'];
      if (!allowedFrom.includes(currWf)) {
        throw createAppError(409, 'INVALID_TRANSITION', `Cannot perform ${normAction} from workflow status ${getWorkflowLabel(currWf)}.`);
      }

      if (startTimer) {
        await acquireArtistLockInTx(transaction, userCtx.userId);
        const dailyStatus = await enforceDailyWorkLimitInTx(transaction, userCtx.userId);
        if (dailyStatus.limitReached) {
          throw createAppError(409, 'DAILY_LIMIT_REACHED', `Daily ${dailyStatus.limitDisplay} working limit reached.`);
        }
        const activeOther = await new sql.Request(transaction)
          .input('UserId', sql.BigInt, userCtx.userId)
          .query(`
            SELECT TOP 1 tl.TimeLogID, tl.TaskID, t.TaskCode
            FROM TimeLog tl WITH (UPDLOCK, HOLDLOCK)
            INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
            WHERE tl.UserID = @UserId AND tl.EndTime IS NULL AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
          `);
        if (activeOther.recordset.length > 0 && Number(activeOther.recordset[0].TaskID) !== resolvedTaskId) {
          throw createAppError(409, 'ANOTHER_TASK_ACTIVE', `Pause active task ${activeOther.recordset[0].TaskCode} before starting another task.`);
        }
        await closeActiveWorkStatusInTx(transaction, userCtx.userId, 'TASK_STARTED');
        if (activeOther.recordset.length === 0) {
          await new sql.Request(transaction)
            .input('TaskId', sql.BigInt, resolvedTaskId)
            .input('UserId', sql.BigInt, userCtx.userId)
            .input('WorkDate', sql.Date, dailyStatus.workDate)
            .query(`INSERT INTO TimeLog (TaskID, UserID, WorkDate, StartTime, EndTime, HoursWorked, Remarks, CreatedDate) VALUES (@TaskId, @UserId, @WorkDate, GETDATE(), NULL, 0, 'Workflow Start Work', GETDATE())`);
        }
      }

      finalNewWf = 'IN_PROGRESS';
      await setAssignmentStatus(currAssignId, finalNewWf, 2);
      await recordWorkflowAuditInTx(transaction, {
        shotId: primaryAssign.ShotID,
        taskId: resolvedTaskId,
        assignmentId: currAssignId,
        actorUserId: userCtx.userId,
        actorRole: userCtx.roleName,
        targetArtistUserId: currArtistUserId,
        actionName: normAction,
        previousWorkflowStatus: currWf,
        newWorkflowStatus: finalNewWf,
        previousCoarseStatusId: primaryAssign.StatusID,
        newCoarseStatusId: 2,
        remarks: cleanRemarks || cleanReason || (normAction === 'RESPOND_CORRECTION' ? 'Artist started correction response' : 'Artist started work')
      });
    } else if (normAction === 'SUBMIT_LEAD_REVIEW') {
      if (!currAssignId || currArtistUserId !== userCtx.userId) {
        throw createAppError(403, 'FORBIDDEN', 'Only the assigned artist can submit this assignment for Lead Review.');
      }
      if (!['IN_PROGRESS', 'LEAD_KB', 'SUP_KB', 'CLIENT_KB'].includes(currWf)) {
        throw createAppError(409, 'INVALID_TRANSITION', `Cannot submit for Lead Review from ${getWorkflowLabel(currWf)}.`);
      }

      await acquireArtistLockInTx(transaction, userCtx.userId);
      await closeAssignmentTimeLogsInTx(transaction, resolvedTaskId, userCtx.userId);

      const insRev = await new sql.Request(transaction)
        .input('TaskId', sql.BigInt, resolvedTaskId)
        .input('AssignmentId', sql.BigInt, currAssignId)
        .input('PrevWf', sql.VarChar(40), currWf)
        .input('NewWf', sql.VarChar(40), 'LEAD_REVIEW')
        .input('Remarks', sql.VarChar(1000), (cleanRemarks || cleanReason || 'Submitted for Lead Review').slice(0, 1000))
        .query(`
          INSERT INTO TaskReview (TaskID, AssignmentID, ReviewerID, ReviewDate, ReviewStatus, ReviewStage, PreviousWorkflowStatus, NewWorkflowStatus, Rating, Remarks)
          OUTPUT INSERTED.ReviewID
          VALUES (@TaskId, @AssignmentId, NULL, GETDATE(), 'Submitted', 'LEAD', @PrevWf, @NewWf, NULL, @Remarks)
        `);
      reviewIdCreated = Number(insRev.recordset[0].ReviewID);

      finalNewWf = 'LEAD_REVIEW';
      await setAssignmentStatus(currAssignId, finalNewWf, 3);
      await recordWorkflowAuditInTx(transaction, {
        shotId: primaryAssign.ShotID,
        taskId: resolvedTaskId,
        assignmentId: currAssignId,
        actorUserId: userCtx.userId,
        actorRole: userCtx.roleName,
        targetArtistUserId: currArtistUserId,
        actionName: normAction,
        previousWorkflowStatus: currWf,
        newWorkflowStatus: finalNewWf,
        previousCoarseStatusId: primaryAssign.StatusID,
        newCoarseStatusId: 3,
        reviewId: reviewIdCreated,
        remarks: cleanRemarks || cleanReason || 'Submitted for Lead Review'
      });

      if (primaryAssign.AssignedBy) {
        await createNotification(transaction, primaryAssign.AssignedBy, 'LEAD_REVIEW_SUBMITTED', 'Lead Review Ready', `${primaryAssign.TaskCode} submitted for Lead Review.`, resolvedTaskId);
      }
    } else if (normAction === 'APPROVE_TO_SUP' || normAction === 'SEND_LEAD_KB') {
      if (!userCtx.isLead) {
        throw createAppError(403, 'FORBIDDEN', 'Only department Team Leads or Super Admin can perform Lead Review actions.');
      }
      if (!userCtx.isSuperAdmin && (!userCtx.stageId || Number(userCtx.stageId) !== Number(primaryAssign.WorkflowStageID))) {
        throw createAppError(403, 'FORBIDDEN', `You can only review Lead submissions in your assigned department (${userCtx.deptName}).`);
      }
      if (!currAssignId || currWf !== 'LEAD_REVIEW') {
        throw createAppError(409, 'INVALID_TRANSITION', `Assignment must be in Lead Review to perform ${normAction}. Current: ${getWorkflowLabel(currWf)}.`);
      }

      if (normAction === 'APPROVE_TO_SUP') {
        // Record Lead approval as a distinct immutable review row ('Lead Approved'), NEVER overwriting artist submit or counting as Supervisor 'Approved'
        const insLeadAppr = await new sql.Request(transaction)
          .input('TaskId', sql.BigInt, resolvedTaskId)
          .input('AssignmentId', sql.BigInt, currAssignId)
          .input('ReviewerId', sql.BigInt, userCtx.userId)
          .input('Rating', sql.Int, rating ? parseInt(rating, 10) : null)
          .input('Remarks', sql.VarChar(1000), (cleanRemarks || cleanReason || 'Lead approved to Supervisor Review').slice(0, 1000))
          .query(`
            INSERT INTO TaskReview (TaskID, AssignmentID, ReviewerID, ReviewDate, ReviewStatus, ReviewStage, PreviousWorkflowStatus, NewWorkflowStatus, Rating, Remarks)
            OUTPUT INSERTED.ReviewID
            VALUES (@TaskId, @AssignmentId, @ReviewerId, GETDATE(), 'Lead Approved', 'LEAD', 'LEAD_REVIEW', 'SUP_REVIEW', @Rating, @Remarks)
          `);
        reviewIdCreated = Number(insLeadAppr.recordset[0].ReviewID);

        finalNewWf = 'SUP_REVIEW';
        await setAssignmentStatus(currAssignId, finalNewWf, 3);
        await recordWorkflowAuditInTx(transaction, {
          shotId: primaryAssign.ShotID,
          taskId: resolvedTaskId,
          assignmentId: currAssignId,
          actorUserId: userCtx.userId,
          actorRole: userCtx.roleName,
          targetArtistUserId: currArtistUserId,
          actionName: normAction,
          previousWorkflowStatus: currWf,
          newWorkflowStatus: finalNewWf,
          previousCoarseStatusId: primaryAssign.StatusID,
          newCoarseStatusId: 3,
          reviewId: reviewIdCreated,
          remarks: cleanRemarks || cleanReason || 'Approved to Supervisor Review'
        });
      } else {
        if (!cleanReason) {
          throw createAppError(400, 'REASON_REQUIRED', 'Reason is mandatory when issuing Lead KB.');
        }
        const insRev = await new sql.Request(transaction)
          .input('TaskId', sql.BigInt, resolvedTaskId)
          .input('AssignmentId', sql.BigInt, currAssignId)
          .input('ReviewerId', sql.BigInt, userCtx.userId)
          .input('Remarks', sql.VarChar(1000), (cleanRemarks || cleanReason).slice(0, 1000))
          .query(`
            INSERT INTO TaskReview (TaskID, AssignmentID, ReviewerID, ReviewDate, ReviewStatus, ReviewStage, PreviousWorkflowStatus, NewWorkflowStatus, Remarks)
            OUTPUT INSERTED.ReviewID
            VALUES (@TaskId, @AssignmentId, @ReviewerId, GETDATE(), 'Rework', 'LEAD', 'LEAD_REVIEW', 'LEAD_KB', @Remarks)
          `);
        reviewIdCreated = Number(insRev.recordset[0].ReviewID);

        const nextRound = await calcNextReworkRound();
        const workedMins = await calcAssignmentWorkedMins(currArtistUserId);
        const insRew = await new sql.Request(transaction)
          .input('TaskId', sql.BigInt, resolvedTaskId)
          .input('AssignmentId', sql.BigInt, currAssignId)
          .input('ShotId', sql.BigInt, primaryAssign.ShotID)
          .input('RequestedBy', sql.BigInt, userCtx.userId)
          .input('Reason', sql.VarChar(1000), cleanReason.slice(0, 1000))
          .input('ReviewId', sql.BigInt, reviewIdCreated)
          .input('AssignedToUserID', sql.BigInt, currArtistUserId)
          .input('AssignedByUserID', sql.BigInt, primaryAssign.AssignedBy || userCtx.userId)
          .input('ReworkRound', sql.Int, nextRound)
          .input('PrevMins', sql.Int, workedMins)
          .input('ReviewerRemarks', sql.NVarChar(2000), (cleanRemarks || cleanReason).slice(0, 2000))
          .input('PrevStatus', sql.VarChar(40), 'LEAD_REVIEW')
          .input('NewStatus', sql.VarChar(40), 'LEAD_KB')
          .query(`
            INSERT INTO TaskRework (
              TaskID, AssignmentID, ShotID, KBSource, PreviousStatus, NewStatus,
              RequestedBy, RequestedDate, Reason, StatusID, ReviewID,
              AssignedToUserID, AssignedByUserID, ReworkRound,
              PreviousWorkedMinutes, AdditionalWorkedMinutes, TotalWorkedMinutes,
              ReviewerRemarks, IsCompleted, CreatedBy, CreatedDate, IsDeleted
            )
            OUTPUT INSERTED.ReworkID
            VALUES (
              @TaskId, @AssignmentId, @ShotId, 'LEAD', @PrevStatus, @NewStatus,
              @RequestedBy, GETDATE(), @Reason, 5, @ReviewId,
              @AssignedToUserID, @AssignedByUserID, @ReworkRound,
              @PrevMins, 0, @PrevMins,
              @ReviewerRemarks, 0, @RequestedBy, GETDATE(), 0
            )
          `);
        reworkIdCreated = Number(insRew.recordset[0].ReworkID);

        finalNewWf = 'LEAD_KB';
        await setAssignmentStatus(currAssignId, finalNewWf, 5);
        await recordWorkflowAuditInTx(transaction, {
          shotId: primaryAssign.ShotID,
          taskId: resolvedTaskId,
          assignmentId: currAssignId,
          actorUserId: userCtx.userId,
          actorRole: userCtx.roleName,
          targetArtistUserId: currArtistUserId,
          actionName: normAction,
          previousWorkflowStatus: currWf,
          newWorkflowStatus: finalNewWf,
          previousCoarseStatusId: primaryAssign.StatusID,
          newCoarseStatusId: 5,
          reviewId: reviewIdCreated,
          reworkId: reworkIdCreated,
          remarks: `${cleanReason}${cleanRemarks ? ' — ' + cleanRemarks : ''}`
        });
        await createNotification(transaction, currArtistUserId, 'LEAD_KB', 'Lead KB Correction', `Lead KB issued on ${primaryAssign.TaskCode}: ${cleanReason}`.slice(0, 450), resolvedTaskId);
      }
    } else if (normAction === 'INTERNAL_APPROVE' || normAction === 'SEND_SUP_KB') {
      // Strictly QC Artist, Production Head (audited override), or Super Admin — NEVER Team Lead
      if (!userCtx.isSupervisorQc) {
        throw createAppError(403, 'FORBIDDEN', 'Only Supervisor / QC Artist, Production Head, or Super Admin can perform Supervisor/QC review actions. Team Leads cannot approve to Internal Approve.');
      }
      if (!currAssignId || currWf !== 'SUP_REVIEW') {
        throw createAppError(409, 'INVALID_TRANSITION', `Assignment must be in Sup Review to perform ${normAction}. Current: ${getWorkflowLabel(currWf)}.`);
      }

      const overridePrefix = userCtx.roleName === 'Production Head' ? '[Production Head QC Override] ' : '';

      if (normAction === 'INTERNAL_APPROVE') {
        await closeAssignmentTimeLogsInTx(transaction, resolvedTaskId, currArtistUserId);

        const insSupRev = await new sql.Request(transaction)
          .input('TaskId', sql.BigInt, resolvedTaskId)
          .input('AssignmentId', sql.BigInt, currAssignId)
          .input('ReviewerId', sql.BigInt, userCtx.userId)
          .input('Rating', sql.Int, rating ? parseInt(rating, 10) : null)
          .input('Remarks', sql.VarChar(1000), `${overridePrefix}${cleanRemarks || cleanReason || 'Internal Approve (QC/Supervisor)'}`.slice(0, 1000))
          .query(`
            INSERT INTO TaskReview (TaskID, AssignmentID, ReviewerID, ReviewDate, ReviewStatus, ReviewStage, PreviousWorkflowStatus, NewWorkflowStatus, Rating, Remarks)
            OUTPUT INSERTED.ReviewID
            VALUES (@TaskId, @AssignmentId, @ReviewerId, GETDATE(), 'Approved', 'SUPERVISOR', 'SUP_REVIEW', 'INTERNAL_APPROVE', @Rating, @Remarks)
          `);
        reviewIdCreated = Number(insSupRev.recordset[0].ReviewID);

        // Close open rework rounds for this specific assignment/artist
        await new sql.Request(transaction)
          .input('TaskId', sql.BigInt, resolvedTaskId)
          .input('Aid', sql.BigInt, currAssignId)
          .input('Uid', sql.BigInt, currArtistUserId)
          .query(`
            UPDATE TaskRework
            SET IsCompleted = 1, ReworkEndTime = ISNULL(ReworkEndTime, GETDATE()), StatusID = 4
            WHERE TaskID = @TaskId
              AND (AssignmentID = @Aid OR (AssignmentID IS NULL AND AssignedToUserID = @Uid))
              AND ISNULL(IsCompleted, 0) = 0
              AND ISNULL(IsDeleted, 0) = 0
          `);

        finalNewWf = 'INTERNAL_APPROVE';
        await setAssignmentStatus(currAssignId, finalNewWf, 4);
        await recordWorkflowAuditInTx(transaction, {
          shotId: primaryAssign.ShotID,
          taskId: resolvedTaskId,
          assignmentId: currAssignId,
          actorUserId: userCtx.userId,
          actorRole: userCtx.roleName,
          targetArtistUserId: currArtistUserId,
          actionName: normAction,
          previousWorkflowStatus: currWf,
          newWorkflowStatus: finalNewWf,
          previousCoarseStatusId: primaryAssign.StatusID,
          newCoarseStatusId: 4,
          reviewId: reviewIdCreated,
          remarks: `${overridePrefix}${cleanRemarks || cleanReason || 'Supervisor/QC Internal Approve'}`
        });
        await createNotification(transaction, currArtistUserId, 'INTERNAL_APPROVE', 'Internally Approved', `${primaryAssign.TaskCode} passed QC Internal Approval.`, resolvedTaskId);
      } else {
        if (!cleanReason) {
          throw createAppError(400, 'REASON_REQUIRED', 'Reason is mandatory when issuing Sup KB.');
        }
        const insRev = await new sql.Request(transaction)
          .input('TaskId', sql.BigInt, resolvedTaskId)
          .input('AssignmentId', sql.BigInt, currAssignId)
          .input('ReviewerId', sql.BigInt, userCtx.userId)
          .input('Remarks', sql.VarChar(1000), `${overridePrefix}${cleanRemarks || cleanReason}`.slice(0, 1000))
          .query(`
            INSERT INTO TaskReview (TaskID, AssignmentID, ReviewerID, ReviewDate, ReviewStatus, ReviewStage, PreviousWorkflowStatus, NewWorkflowStatus, Remarks)
            OUTPUT INSERTED.ReviewID
            VALUES (@TaskId, @AssignmentId, @ReviewerId, GETDATE(), 'Rework', 'SUPERVISOR', 'SUP_REVIEW', 'SUP_KB', @Remarks)
          `);
        reviewIdCreated = Number(insRev.recordset[0].ReviewID);

        const nextRound = await calcNextReworkRound();
        const workedMins = await calcAssignmentWorkedMins(currArtistUserId);
        const insRew = await new sql.Request(transaction)
          .input('TaskId', sql.BigInt, resolvedTaskId)
          .input('AssignmentId', sql.BigInt, currAssignId)
          .input('ShotId', sql.BigInt, primaryAssign.ShotID)
          .input('RequestedBy', sql.BigInt, userCtx.userId)
          .input('Reason', sql.VarChar(1000), `${overridePrefix}${cleanReason}`.slice(0, 1000))
          .input('ReviewId', sql.BigInt, reviewIdCreated)
          .input('AssignedToUserID', sql.BigInt, currArtistUserId)
          .input('AssignedByUserID', sql.BigInt, primaryAssign.AssignedBy || userCtx.userId)
          .input('ReworkRound', sql.Int, nextRound)
          .input('PrevMins', sql.Int, workedMins)
          .input('ReviewerRemarks', sql.NVarChar(2000), (cleanRemarks || cleanReason).slice(0, 2000))
          .input('PrevStatus', sql.VarChar(40), 'SUP_REVIEW')
          .input('NewStatus', sql.VarChar(40), 'SUP_KB')
          .query(`
            INSERT INTO TaskRework (
              TaskID, AssignmentID, ShotID, KBSource, PreviousStatus, NewStatus,
              RequestedBy, RequestedDate, Reason, StatusID, ReviewID,
              AssignedToUserID, AssignedByUserID, ReworkRound,
              PreviousWorkedMinutes, AdditionalWorkedMinutes, TotalWorkedMinutes,
              ReviewerRemarks, IsCompleted, CreatedBy, CreatedDate, IsDeleted
            )
            OUTPUT INSERTED.ReworkID
            VALUES (
              @TaskId, @AssignmentId, @ShotId, 'SUPERVISOR', @PrevStatus, @NewStatus,
              @RequestedBy, GETDATE(), @Reason, 5, @ReviewId,
              @AssignedToUserID, @AssignedByUserID, @ReworkRound,
              @PrevMins, 0, @PrevMins,
              @ReviewerRemarks, 0, @RequestedBy, GETDATE(), 0
            )
          `);
        reworkIdCreated = Number(insRew.recordset[0].ReworkID);

        finalNewWf = 'SUP_KB';
        await setAssignmentStatus(currAssignId, finalNewWf, 5);
        await recordWorkflowAuditInTx(transaction, {
          shotId: primaryAssign.ShotID,
          taskId: resolvedTaskId,
          assignmentId: currAssignId,
          actorUserId: userCtx.userId,
          actorRole: userCtx.roleName,
          targetArtistUserId: currArtistUserId,
          actionName: normAction,
          previousWorkflowStatus: currWf,
          newWorkflowStatus: finalNewWf,
          previousCoarseStatusId: primaryAssign.StatusID,
          newCoarseStatusId: 5,
          reviewId: reviewIdCreated,
          reworkId: reworkIdCreated,
          remarks: `${overridePrefix}${cleanReason}${cleanRemarks ? ' — ' + cleanRemarks : ''}`
        });
        await createNotification(transaction, currArtistUserId, 'SUP_KB', 'Supervisor KB Correction', `Supervisor KB issued on ${primaryAssign.TaskCode}: ${cleanReason}`.slice(0, 450), resolvedTaskId);
      }
    } else if (normAction === 'HOLD' || normAction === 'INTERNAL_HOLD') {
      if (!userCtx.isProduction) {
        throw createAppError(403, 'FORBIDDEN', 'Only Production / Management users can place work on Hold.');
      }
      if (!cleanReason) {
        throw createAppError(400, 'REASON_REQUIRED', `A reason is required for ${normAction === 'HOLD' ? 'Hold' : 'Internal Hold'}.`);
      }
      if (currWf === 'OMIT' || currWf === 'FINAL_APPROVE' || currWf === normAction) {
        throw createAppError(409, 'INVALID_TRANSITION', `Cannot place ${getWorkflowLabel(currWf)} into ${getWorkflowLabel(normAction)}.`);
      }

      await closeAssignmentTimeLogsInTx(transaction, resolvedTaskId, currAssignId ? currArtistUserId : null);
      finalNewWf = normAction;
      if (currAssignId) {
        await setAssignmentStatus(currAssignId, finalNewWf, Number(primaryAssign.StatusID) || 1, {
          previousWorkflowStatus: currWf,
          holdReason: cleanReason
        });
      }
      await recordWorkflowAuditInTx(transaction, {
        shotId: primaryAssign.ShotID,
        taskId: resolvedTaskId,
        assignmentId: currAssignId,
        actorUserId: userCtx.userId,
        actorRole: userCtx.roleName,
        targetArtistUserId: currArtistUserId,
        actionName: normAction,
        previousWorkflowStatus: currWf,
        newWorkflowStatus: finalNewWf,
        remarks: cleanReason
      });
    } else if (normAction === 'RESUME_HOLD') {
      if (!userCtx.isProduction) {
        throw createAppError(403, 'FORBIDDEN', 'Only Production / Management users can resume held work.');
      }
      if (currWf !== 'HOLD' && currWf !== 'INTERNAL_HOLD') {
        throw createAppError(409, 'INVALID_TRANSITION', `Assignment is not on Hold (Current: ${getWorkflowLabel(currWf)}).`);
      }
      const restoreWf = primaryAssign.PreviousWorkflowStatus || primaryAssign.TaskWorkflowStatus || 'READY_TO_START';
      const resolvedRestoreWf = VALID_WORKFLOW_CODES.has(restoreWf) && restoreWf !== 'HOLD' && restoreWf !== 'INTERNAL_HOLD'
        ? restoreWf
        : 'READY_TO_START';
      const restoreCoarse = workflowStatusToCoarseStatusId(resolvedRestoreWf, primaryAssign.StatusID || 1);

      finalNewWf = resolvedRestoreWf;
      if (currAssignId) {
        await setAssignmentStatus(currAssignId, finalNewWf, restoreCoarse, {
          previousWorkflowStatus: null,
          holdReason: null
        });
      }
      await recordWorkflowAuditInTx(transaction, {
        shotId: primaryAssign.ShotID,
        taskId: resolvedTaskId,
        assignmentId: currAssignId,
        actorUserId: userCtx.userId,
        actorRole: userCtx.roleName,
        targetArtistUserId: currArtistUserId,
        actionName: normAction,
        previousWorkflowStatus: currWf,
        newWorkflowStatus: finalNewWf,
        previousCoarseStatusId: primaryAssign.StatusID,
        newCoarseStatusId: restoreCoarse,
        remarks: cleanRemarks || cleanReason || `Resumed from ${getWorkflowLabel(currWf)} to ${getWorkflowLabel(finalNewWf)}`
      });
    } else if (normAction === 'OMIT') {
      if (!userCtx.isProduction) {
        throw createAppError(403, 'FORBIDDEN', 'Only Production / Management users can Omit (soft-cancel) tasks.');
      }
      if (!cleanReason) {
        throw createAppError(400, 'REASON_REQUIRED', 'A mandatory reason is required to Omit a task.');
      }
      if (currWf === 'OMIT') {
        throw createAppError(409, 'ALREADY_OMITTED', 'Assignment/Task is already Omitted.');
      }

      // Mandatory correction #5: soft workflow state OMIT preserves TaskAssignment & TaskMaster.IsActive=1
      finalNewWf = 'OMIT';
      const omitTargets = assignmentId
        ? allTaskAssigns.filter((a) => Number(a.AssignmentID) === Number(assignmentId))
        : allTaskAssigns;
      if (omitTargets.length > 0) {
        for (const tgt of omitTargets) {
          const tgtWf = resolveEffectiveAssignmentWorkflow(tgt);
          if (tgtWf === 'OMIT') continue;
          await closeAssignmentTimeLogsInTx(transaction, resolvedTaskId, Number(tgt.UserID));
          await setAssignmentStatus(Number(tgt.AssignmentID), 'OMIT', Number(tgt.StatusID) || 1, {
            previousWorkflowStatus: tgtWf,
            omitReason: cleanReason
          });
          await recordWorkflowAuditInTx(transaction, {
            shotId: primaryAssign.ShotID,
            taskId: resolvedTaskId,
            assignmentId: Number(tgt.AssignmentID),
            actorUserId: userCtx.userId,
            actorRole: userCtx.roleName,
            targetArtistUserId: Number(tgt.UserID),
            actionName: normAction,
            previousWorkflowStatus: tgtWf,
            newWorkflowStatus: 'OMIT',
            remarks: cleanReason
          });
        }
      } else {
        await closeAssignmentTimeLogsInTx(transaction, resolvedTaskId, null);
        await recordWorkflowAuditInTx(transaction, {
          shotId: primaryAssign.ShotID,
          taskId: resolvedTaskId,
          assignmentId: null,
          actorUserId: userCtx.userId,
          actorRole: userCtx.roleName,
          targetArtistUserId: null,
          actionName: normAction,
          previousWorkflowStatus: currWf,
          newWorkflowStatus: 'OMIT',
          remarks: cleanReason
        });
      }
    } else if (normAction === 'SEND_TO_CLIENT') {
      if (!userCtx.isProduction) {
        throw createAppError(403, 'FORBIDDEN', 'Only Production / Management users can send internally approved work to Client.');
      }
      const parsedClientId = parseInt(clientId, 10);
      if (isNaN(parsedClientId) || parsedClientId <= 0) {
        throw createAppError(400, 'CLIENT_REQUIRED', 'Valid client selection is required to send to Client.');
      }

      // Ensure ALL active non-omitted assignments on this task are INTERNAL_APPROVE
      const activeNonOmit = allTaskAssigns.filter((a) => resolveEffectiveAssignmentWorkflow(a) !== 'OMIT');
      if (activeNonOmit.length > 0 && !activeNonOmit.every((a) => resolveEffectiveAssignmentWorkflow(a) === 'INTERNAL_APPROVE')) {
        throw createAppError(409, 'NOT_INTERNALLY_APPROVED', `All active assignments on ${primaryAssign.TaskCode} must reach Internal Approve before sending to Client.`);
      }
      if (activeNonOmit.length === 0 && primaryAssign.TaskStatusID !== 4) {
        throw createAppError(409, 'NOT_INTERNALLY_APPROVED', `Task ${primaryAssign.TaskCode} must reach Internal Approve before sending to Client.`);
      }

      // Verify Approved TaskReview exists
      const revCheck = await new sql.Request(transaction)
        .input('TaskId', sql.BigInt, resolvedTaskId)
        .query(`SELECT COUNT(*) AS cnt FROM TaskReview WHERE TaskID = @TaskId AND ReviewStatus = 'Approved'`);
      if (!revCheck.recordset[0].cnt) {
        throw createAppError(409, 'APPROVAL_RECORD_MISSING', 'Task requires an internal Approved TaskReview record before Client delivery.');
      }

      // Check existing active client submissions for this (ShotID, StageID)
      const prevSubRes = await new sql.Request(transaction)
        .input('ShotId', sql.BigInt, primaryAssign.ShotID)
        .input('StageId', sql.BigInt, primaryAssign.WorkflowStageID)
        .query(`
          SELECT SubmissionID, VersionLabel, ClientStatus, RevisionRound
          FROM ShotClientSubmission WITH (UPDLOCK, HOLDLOCK)
          WHERE ShotID = @ShotId AND WorkflowStageID = @StageId AND ISNULL(IsDeleted, 0) = 0
          ORDER BY SentDate DESC, SubmissionID DESC
        `);
      const existingSubs = prevSubRes.recordset || [];
      const latestSub = existingSubs[0] || null;
      if (latestSub && latestSub.ClientStatus !== 'CLIENT_REVISION') {
        throw createAppError(409, 'ACTIVE_SUBMISSION_EXISTS', `Shot already has an active client submission (${latestSub.VersionLabel} · ${latestSub.ClientStatus}).`);
      }

      const finalVersion = (versionLabel && String(versionLabel).trim()) || incrementVersionLabel(latestSub?.VersionLabel);
      if (existingSubs.some((s) => String(s.VersionLabel).toLowerCase() === finalVersion.toLowerCase())) {
        throw createAppError(409, 'DUPLICATE_VERSION', `Version ${finalVersion} already exists for this shot stage.`);
      }

      const isResub = Boolean(latestSub && latestSub.ClientStatus === 'CLIENT_REVISION');
      const revRound = isResub ? Number(latestSub.RevisionRound || 0) : 0;

      const insSub = await new sql.Request(transaction)
        .input('ShotId', sql.BigInt, primaryAssign.ShotID)
        .input('TaskId', sql.BigInt, resolvedTaskId)
        .input('ProjectId', sql.BigInt, primaryAssign.ProjectId)
        .input('StageId', sql.BigInt, primaryAssign.WorkflowStageID)
        .input('ClientId', sql.BigInt, parsedClientId)
        .input('VersionLabel', sql.NVarChar(50), finalVersion.slice(0, 50))
        .input('RevisionRound', sql.Int, revRound)
        .input('IsResub', sql.Bit, isResub ? 1 : 0)
        .input('PrevSubId', sql.BigInt, isResub ? latestSub.SubmissionID : null)
        .input('SubmittedBy', sql.BigInt, userCtx.userId)
        .input('DeliveryRef', sql.NVarChar(500), deliveryReference ? String(deliveryReference).trim().slice(0, 500) : null)
        .input('Remarks', sql.NVarChar(1000), (cleanRemarks || cleanReason || '').slice(0, 1000) || null)
        .query(`
          INSERT INTO ShotClientSubmission (
            ShotID, TaskID, ProjectID, WorkflowStageID, ClientID, VersionLabel,
            ClientStatus, RevisionRound, IsResubmission, PreviousSubmissionID,
            SentDate, SubmittedBy, DeliveryReference, Remarks, IsDeleted, CreatedAt
          )
          OUTPUT INSERTED.SubmissionID
          VALUES (
            @ShotId, @TaskId, @ProjectId, @StageId, @ClientId, @VersionLabel,
            'SENT', @RevisionRound, @IsResub, @PrevSubId,
            GETDATE(), @SubmittedBy, @DeliveryRef, @Remarks, 0, GETDATE()
          )
        `);
      submissionIdRef = Number(insSub.recordset[0].SubmissionID);

      await new sql.Request(transaction)
        .input('SubId', sql.BigInt, submissionIdRef)
        .input('ShotId', sql.BigInt, primaryAssign.ShotID)
        .input('ActionType', sql.VarChar(50), isResub ? 'RESUBMITTED' : 'SUBMITTED')
        .input('FromStatus', sql.VarChar(30), isResub ? 'CLIENT_REVISION' : null)
        .input('ToStatus', sql.VarChar(30), 'SENT')
        .input('Actor', sql.BigInt, userCtx.userId)
        .input('Remarks', sql.NVarChar(2000), cleanRemarks || cleanReason || `Submitted ${finalVersion} to client`)
        .query(`
          INSERT INTO ShotClientSubmissionHistory (SubmissionID, ShotID, ActionType, FromStatus, ToStatus, ActorUserID, Remarks, ActionDate)
          VALUES (@SubId, @ShotId, @ActionType, @FromStatus, @ToStatus, @Actor, @Remarks, GETDATE())
        `);

      finalNewWf = 'CLIENT_REVIEW_PENDING';
      for (const a of activeNonOmit) {
        await setAssignmentStatus(Number(a.AssignmentID), 'CLIENT_REVIEW_PENDING', 4);
      }
      await recordWorkflowAuditInTx(transaction, {
        shotId: primaryAssign.ShotID,
        taskId: resolvedTaskId,
        assignmentId: currAssignId,
        actorUserId: userCtx.userId,
        actorRole: userCtx.roleName,
        targetArtistUserId: currArtistUserId,
        actionName: normAction,
        previousWorkflowStatus: currWf,
        newWorkflowStatus: finalNewWf,
        clientSubmissionId: submissionIdRef,
        remarks: `Sent ${finalVersion}${deliveryReference ? ` (${deliveryReference})` : ''}`
      });
    } else if (normAction === 'RECORD_CLIENT_KB' || normAction === 'RECORD_CLIENT_APPROVAL') {
      if (!userCtx.isProduction) {
        throw createAppError(403, 'FORBIDDEN', 'Only Production / Management users can record Client responses.');
      }
      if (currWf !== 'CLIENT_REVIEW_PENDING') {
        throw createAppError(409, 'INVALID_TRANSITION', `Task must be in Client Review Pending to perform ${normAction}. Current: ${getWorkflowLabel(currWf)}.`);
      }

      const subRes = await new sql.Request(transaction)
        .input('ShotId', sql.BigInt, primaryAssign.ShotID)
        .input('StageId', sql.BigInt, primaryAssign.WorkflowStageID)
        .query(`
          SELECT TOP 1 * FROM ShotClientSubmission WITH (UPDLOCK, HOLDLOCK)
          WHERE ShotID = @ShotId AND WorkflowStageID = @StageId AND ISNULL(IsDeleted, 0) = 0
          ORDER BY SentDate DESC, SubmissionID DESC
        `);
      const activeSub = subRes.recordset?.[0];
      if (!activeSub || !['SENT', 'REVIEW_PENDING', 'ARTIST_RESUBMITTED', 'LEAD_ACCEPTED'].includes(activeSub.ClientStatus)) {
        throw createAppError(409, 'NO_PENDING_CLIENT_SUBMISSION', 'No active pending client submission found to decide.');
      }
      submissionIdRef = Number(activeSub.SubmissionID);

      if (normAction === 'RECORD_CLIENT_APPROVAL') {
        await new sql.Request(transaction)
          .input('SubId', sql.BigInt, submissionIdRef)
          .input('By', sql.BigInt, userCtx.userId)
          .input('Feedback', sql.NVarChar(2000), (cleanRemarks || cleanReason || '').slice(0, 2000) || null)
          .query(`
            UPDATE ShotClientSubmission
            SET ClientStatus = 'APPROVED',
                ClientReviewedDate = GETDATE(),
                ReviewedByUserID = @By,
                ClientFeedback = COALESCE(@Feedback, ClientFeedback),
                UpdatedAt = GETDATE()
            WHERE SubmissionID = @SubId
          `);

        await new sql.Request(transaction)
          .input('SubId', sql.BigInt, submissionIdRef)
          .input('ShotId', sql.BigInt, primaryAssign.ShotID)
          .input('FromStatus', sql.VarChar(30), activeSub.ClientStatus)
          .input('Actor', sql.BigInt, userCtx.userId)
          .input('Remarks', sql.NVarChar(2000), cleanRemarks || cleanReason || 'Client Final Approval recorded')
          .query(`
            INSERT INTO ShotClientSubmissionHistory (SubmissionID, ShotID, ActionType, FromStatus, ToStatus, ActorUserID, Remarks, ActionDate)
            VALUES (@SubId, @ShotId, 'CLIENT_APPROVED', @FromStatus, 'APPROVED', @Actor, @Remarks, GETDATE())
          `);

        finalNewWf = 'FINAL_APPROVE';
        const activeNonOmit = allTaskAssigns.filter((a) => resolveEffectiveAssignmentWorkflow(a) !== 'OMIT');
        for (const a of activeNonOmit) {
          await setAssignmentStatus(Number(a.AssignmentID), 'FINAL_APPROVE', 4);
        }
        await recordWorkflowAuditInTx(transaction, {
          shotId: primaryAssign.ShotID,
          taskId: resolvedTaskId,
          assignmentId: currAssignId,
          actorUserId: userCtx.userId,
          actorRole: userCtx.roleName,
          targetArtistUserId: currArtistUserId,
          actionName: normAction,
          previousWorkflowStatus: 'CLIENT_REVIEW_PENDING',
          newWorkflowStatus: 'FINAL_APPROVE',
          clientSubmissionId: submissionIdRef,
          remarks: cleanRemarks || cleanReason || `Client approved ${activeSub.VersionLabel}`
        });
      } else {
        // RECORD_CLIENT_KB — NEVER assign the same task's correction to every artist blindly!
        if (!cleanReason) {
          throw createAppError(400, 'REASON_REQUIRED', 'Client feedback / reason is mandatory when recording Client KB.');
        }

        const pendingAssigns = allTaskAssigns.filter((a) => resolveEffectiveAssignmentWorkflow(a) === 'CLIENT_REVIEW_PENDING');
        let targets = [];
        if (Array.isArray(targetAssignmentIds) && targetAssignmentIds.length > 0) {
          const idSet = new Set(targetAssignmentIds.map((x) => Number(x)));
          targets = pendingAssigns.filter((a) => idSet.has(Number(a.AssignmentID)));
        } else if (assignmentId && pendingAssigns.some((a) => Number(a.AssignmentID) === Number(assignmentId)) && pendingAssigns.length === 1) {
          targets = pendingAssigns;
        } else if (assignmentId && pendingAssigns.some((a) => Number(a.AssignmentID) === Number(assignmentId))) {
          targets = pendingAssigns.filter((a) => Number(a.AssignmentID) === Number(assignmentId));
        } else if (pendingAssigns.length === 1) {
          targets = pendingAssigns;
        }

        if (pendingAssigns.length > 1 && targets.length === 0) {
          throw createAppError(400, 'TARGET_ARTIST_REQUIRED', 'Multi-artist task requires explicitly selecting the target artist assignment receiving the Client KB.');
        }
        if (targets.length === 0 && allTaskAssigns.length === 0) {
          throw createAppError(400, 'NO_ASSIGNMENT_FOUND', 'Task has no artist assignment to return Client KB to.');
        }
        if (targets.length === 0) {
          targets = [primaryAssign];
        }

        let primaryReworkId = null;
        for (const tgt of targets) {
          const tgtAid = Number(tgt.AssignmentID);
          const tgtUid = Number(tgt.UserID);
          const nextRound = await calcNextReworkRound();
          const workedMins = await calcAssignmentWorkedMins(tgtUid);

          const insRew = await new sql.Request(transaction)
            .input('TaskId', sql.BigInt, resolvedTaskId)
            .input('AssignmentId', sql.BigInt, tgtAid)
            .input('ShotId', sql.BigInt, primaryAssign.ShotID)
            .input('SubId', sql.BigInt, submissionIdRef)
            .input('RequestedBy', sql.BigInt, userCtx.userId)
            .input('Reason', sql.VarChar(1000), cleanReason.slice(0, 1000))
            .input('AssignedToUserID', sql.BigInt, tgtUid)
            .input('AssignedByUserID', sql.BigInt, tgt.AssignedBy || userCtx.userId)
            .input('ReworkRound', sql.Int, nextRound)
            .input('PrevMins', sql.Int, workedMins)
            .input('ReviewerRemarks', sql.NVarChar(2000), (cleanRemarks || cleanReason).slice(0, 2000))
            .input('PrevStatus', sql.VarChar(40), 'CLIENT_REVIEW_PENDING')
            .input('NewStatus', sql.VarChar(40), 'CLIENT_KB')
            .query(`
              INSERT INTO TaskRework (
                TaskID, AssignmentID, ShotID, KBSource, PreviousStatus, NewStatus, ClientSubmissionID,
                RequestedBy, RequestedDate, Reason, StatusID, ReviewID,
                AssignedToUserID, AssignedByUserID, ReworkRound,
                PreviousWorkedMinutes, AdditionalWorkedMinutes, TotalWorkedMinutes,
                ReviewerRemarks, IsCompleted, CreatedBy, CreatedDate, IsDeleted
              )
              OUTPUT INSERTED.ReworkID
              VALUES (
                @TaskId, @AssignmentId, @ShotId, 'CLIENT', @PrevStatus, @NewStatus, @SubId,
                @RequestedBy, GETDATE(), @Reason, 5, NULL,
                @AssignedToUserID, @AssignedByUserID, @ReworkRound,
                @PrevMins, 0, @PrevMins,
                @ReviewerRemarks, 0, @RequestedBy, GETDATE(), 0
              )
            `);
          const rwId = Number(insRew.recordset[0].ReworkID);
          if (!primaryReworkId) primaryReworkId = rwId;

          await setAssignmentStatus(tgtAid, 'CLIENT_KB', 5);
          await recordWorkflowAuditInTx(transaction, {
            shotId: primaryAssign.ShotID,
            taskId: resolvedTaskId,
            assignmentId: tgtAid,
            actorUserId: userCtx.userId,
            actorRole: userCtx.roleName,
            targetArtistUserId: tgtUid,
            actionName: normAction,
            previousWorkflowStatus: 'CLIENT_REVIEW_PENDING',
            newWorkflowStatus: 'CLIENT_KB',
            previousCoarseStatusId: tgt.StatusID,
            newCoarseStatusId: 5,
            reworkId: rwId,
            clientSubmissionId: submissionIdRef,
            remarks: `${cleanReason}${cleanRemarks ? ' — ' + cleanRemarks : ''}`
          });
          await createNotification(transaction, tgtUid, 'CLIENT_REVISION', 'Client KB Correction', `Client revision issued on ${primaryAssign.TaskCode}: ${cleanReason}`.slice(0, 450), resolvedTaskId);
        }
        reworkIdCreated = primaryReworkId;

        await new sql.Request(transaction)
          .input('SubId', sql.BigInt, submissionIdRef)
          .input('RevRound', sql.Int, Number(activeSub.RevisionRound || 0) + 1)
          .input('By', sql.BigInt, userCtx.userId)
          .input('Feedback', sql.NVarChar(2000), `${cleanReason}${cleanRemarks ? ' — ' + cleanRemarks : ''}`.slice(0, 2000))
          .input('ReworkId', sql.BigInt, primaryReworkId)
          .query(`
            UPDATE ShotClientSubmission
            SET ClientStatus = 'CLIENT_REVISION',
                RevisionRound = @RevRound,
                ClientReviewedDate = GETDATE(),
                ReviewedByUserID = @By,
                ClientFeedback = @Feedback,
                TaskReworkID = @ReworkId,
                UpdatedAt = GETDATE()
            WHERE SubmissionID = @SubId
          `);

        await new sql.Request(transaction)
          .input('SubId', sql.BigInt, submissionIdRef)
          .input('ShotId', sql.BigInt, primaryAssign.ShotID)
          .input('FromStatus', sql.VarChar(30), activeSub.ClientStatus)
          .input('Actor', sql.BigInt, userCtx.userId)
          .input('Remarks', sql.NVarChar(2000), `${cleanReason}${cleanRemarks ? ' — ' + cleanRemarks : ''}`.slice(0, 2000))
          .query(`
            INSERT INTO ShotClientSubmissionHistory (SubmissionID, ShotID, ActionType, FromStatus, ToStatus, ActorUserID, Remarks, ActionDate)
            VALUES (@SubId, @ShotId, 'CLIENT_REVISION_REQUESTED', @FromStatus, 'CLIENT_REVISION', @Actor, @Remarks, GETDATE())
          `);

        finalNewWf = 'CLIENT_KB';
      }
    } else {
      throw createAppError(400, 'UNSUPPORTED_ACTION', `Unsupported workflow action: ${normAction}`);
    }

    // 3. Always re-derive and synchronize TaskMaster.WorkflowStatus + coarse StatusID
    const syncRes = await syncTaskWorkflowInTx(transaction, resolvedTaskId, userCtx.userId, {
      unassignedWorkflowStatus: allTaskAssigns.length === 0 ? finalNewWf : undefined,
      unassignedPreviousWorkflowStatus: allTaskAssigns.length === 0 && (finalNewWf === 'HOLD' || finalNewWf === 'INTERNAL_HOLD') ? currWf : (allTaskAssigns.length === 0 && normAction === 'RESUME_HOLD' ? null : undefined),
      holdReason: (finalNewWf === 'HOLD' || finalNewWf === 'INTERNAL_HOLD') ? cleanReason : (normAction === 'RESUME_HOLD' ? null : undefined),
      omitReason: finalNewWf === 'OMIT' ? cleanReason : undefined
    });

    await transaction.commit();

    return {
      success: true,
      action: normAction,
      taskId: resolvedTaskId,
      assignmentId: currAssignId,
      previousWorkflowStatus: currWf,
      newWorkflowStatus: finalNewWf,
      newWorkflowStatusLabel: getWorkflowLabel(finalNewWf),
      taskWorkflowStatus: syncRes?.newTaskWorkflowStatus || finalNewWf,
      taskStatusId: syncRes?.newTaskStatusId || null,
      reviewId: reviewIdCreated,
      reworkId: reworkIdCreated,
      clientSubmissionId: submissionIdRef
    };
  } catch (err) {
    try { await transaction.rollback(); } catch {}
    throw err;
  }
}

/**
 * Full event-level KB History + Workflow Audit + Client Submissions for Department Task & Task Detail drawers.
 */
async function getTaskKbHistory(taskId) {
  const parsedId = parseInt(taskId, 10);
  if (isNaN(parsedId) || parsedId <= 0) {
    throw createAppError(400, 'INVALID_TASK_ID', 'Invalid taskId');
  }

  const pool = await sql.connect(config);
  const [taskRes, reworkRes, reviewRes, subRes, auditRes] = await Promise.all([
    pool.request().input('TaskId', sql.BigInt, parsedId).query(`
      SELECT
        t.TaskID AS taskId, t.TaskCode AS taskCode, t.TaskName AS taskName,
        sm.ShotId AS shotId, sm.ShotCode AS shotCode,
        pm.ProjectId AS projectId, pm.ProjectCode AS projectCode, pm.ProjectName AS projectName,
        w.StageId AS stageId, w.StageName AS stageName,
        t.StatusID AS coarseStatusId, t.WorkflowStatus AS taskWorkflowStatus
      FROM TaskMaster t
      INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
      WHERE t.TaskID = @TaskId
    `),
    pool.request().input('TaskId', sql.BigInt, parsedId).query(`
      SELECT
        rw.ReworkID AS reworkId,
        rw.TaskID AS taskId,
        COALESCE(rw.ShotID, t.ShotID) AS shotId,
        sm.ShotCode AS shotCode,
        t.TaskCode AS taskCode,
        rw.AssignmentID AS assignmentId,
        rw.AssignedToUserID AS artistUserId,
        au.FullName AS artistName,
        rw.RequestedBy AS reviewerUserId,
        ru.FullName AS reviewerName,
        reviewerRole.RoleName AS reviewerRole,
        rw.ReviewID AS reviewId,
        rw.ClientSubmissionID AS clientSubmissionId,
        rw.ReworkRound AS reworkRound,
        CASE
          WHEN rw.KBSource IS NOT NULL THEN rw.KBSource
          WHEN rw.ReviewID IS NULL AND rw.Reason = 'Client Revision' THEN 'CLIENT'
          ELSE 'LEGACY_INTERNAL'
        END AS kbSource,
        rw.Reason AS reason,
        rw.ReviewerRemarks AS reviewerRemarks,
        rw.PreviousStatus AS previousStatus,
        rw.NewStatus AS newStatus,
        rw.RequestedDate AS timestamp,
        rw.IsCompleted AS isCompleted,
        ISNULL(rw.IsDeleted, 0) AS isDeleted,
        COALESCE(ta.WorkflowStatus, CASE ta.StatusID WHEN 4 THEN 'INTERNAL_APPROVE' WHEN 5 THEN 'LEAD_KB' WHEN 3 THEN 'LEAD_REVIEW' WHEN 2 THEN 'IN_PROGRESS' ELSE 'READY_TO_START' END) AS currentAssignmentWorkflowStatus
      FROM TaskRework rw
      INNER JOIN TaskMaster t ON rw.TaskID = t.TaskID
      INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      LEFT JOIN TaskAssignment ta ON rw.AssignmentID = ta.AssignmentID
      LEFT JOIN UserMaster au ON rw.AssignedToUserID = au.UserId
      LEFT JOIN UserMaster ru ON rw.RequestedBy = ru.UserId
      LEFT JOIN RoleMaster reviewerRole ON ru.RoleId = reviewerRole.RoleId
      WHERE rw.TaskID = @TaskId AND ISNULL(rw.IsDeleted, 0) = 0
      ORDER BY rw.RequestedDate DESC, rw.ReworkID DESC
    `),
    pool.request().input('TaskId', sql.BigInt, parsedId).query(`
      SELECT
        tr.ReviewID AS reviewId, tr.AssignmentID AS assignmentId, tr.ReviewDate AS reviewDate,
        tr.ReviewStatus AS reviewStatus, tr.ReviewStage AS reviewStage,
        tr.PreviousWorkflowStatus AS previousWorkflowStatus, tr.NewWorkflowStatus AS newWorkflowStatus,
        tr.Rating AS rating, tr.Remarks AS remarks,
        ru.FullName AS reviewerName,
        au.FullName AS artistName
      FROM TaskReview tr
      LEFT JOIN UserMaster ru ON tr.ReviewerID = ru.UserId
      LEFT JOIN TaskAssignment ta ON tr.AssignmentID = ta.AssignmentID
      LEFT JOIN UserMaster au ON ta.UserID = au.UserId
      WHERE tr.TaskID = @TaskId
      ORDER BY tr.ReviewDate DESC, tr.ReviewID DESC
    `),
    pool.request().input('TaskId', sql.BigInt, parsedId).query(`
      SELECT
        s.SubmissionID AS submissionId, s.VersionLabel AS versionLabel, s.ClientStatus AS clientStatus,
        s.RevisionRound AS revisionRound, s.SentDate AS sentDate, s.ClientReviewedDate AS clientReviewedDate,
        s.DeliveryReference AS deliveryReference, s.Remarks AS remarks, s.ClientFeedback AS clientFeedback,
        c.ClientName AS clientName
      FROM ShotClientSubmission s
      INNER JOIN ClientMaster c ON s.ClientID = c.ClientId
      INNER JOIN TaskMaster t ON s.ShotID = t.ShotID AND s.WorkflowStageID = t.WorkflowStageID
      WHERE t.TaskID = @TaskId AND ISNULL(s.IsDeleted, 0) = 0
      ORDER BY s.SentDate DESC, s.SubmissionID DESC
    `),
    pool.request().input('TaskId', sql.BigInt, parsedId).query(`
      SELECT
        al.AuditID AS auditId, al.AssignmentID AS assignmentId, al.ActionName AS actionName,
        al.PreviousWorkflowStatus AS previousStatus, al.NewWorkflowStatus AS newStatus,
        al.Remarks AS remarks, al.CreatedAt AS createdAt,
        actor.FullName AS actorName, al.ActorRole AS actorRole,
        artist.FullName AS targetArtistName
      FROM TaskWorkflowAuditLog al
      LEFT JOIN UserMaster actor ON al.ActorUserID = actor.UserId
      LEFT JOIN UserMaster artist ON al.TargetArtistUserID = artist.UserId
      WHERE al.TaskID = @TaskId
      ORDER BY al.CreatedAt DESC, al.AuditID DESC
    `)
  ]);

  if (!taskRes.recordset?.[0]) {
    throw createAppError(404, 'TASK_NOT_FOUND', `Task ${parsedId} not found.`);
  }

  const events = reworkRes.recordset || [];
  let leadKbCount = 0;
  let supKbCount = 0;
  let legacyInternalKbCount = 0;
  let clientKbCount = 0;

  for (const ev of events) {
    if (ev.kbSource === 'LEAD') leadKbCount++;
    else if (ev.kbSource === 'SUPERVISOR') supKbCount++;
    else if (ev.kbSource === 'CLIENT') clientKbCount++;
    else legacyInternalKbCount++;
  }

  return {
    success: true,
    task: taskRes.recordset[0],
    summary: {
      leadKbCount,
      supKbCount,
      legacyInternalKbCount,
      totalInternalKbCount: leadKbCount + supKbCount + legacyInternalKbCount,
      clientKbCount
    },
    events,
    reviews: reviewRes.recordset || [],
    clientSubmissions: subRes.recordset || [],
    workflowAudit: auditRes.recordset || []
  };
}

module.exports = {
  getUnifiedReviewQueue,
  performWorkflowTransition,
  getTaskKbHistory,
  getUserRoleContext
};
