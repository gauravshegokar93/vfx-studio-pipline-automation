const { sql } = require('../config/db');
const { logTaskHistory } = require('./historyHelper');

const WORKFLOW_STATES = {
  READY_TO_START: { code: 'READY_TO_START', label: 'Ready to Start', group: 'ARTIST', coarseStatusId: 1, order: 1 },
  IN_PROGRESS: { code: 'IN_PROGRESS', label: 'In Progress', group: 'ARTIST', coarseStatusId: 2, order: 2 },
  LEAD_REVIEW: { code: 'LEAD_REVIEW', label: 'Lead Review', group: 'LEAD', coarseStatusId: 3, order: 3 },
  LEAD_KB: { code: 'LEAD_KB', label: 'Lead KB', group: 'LEAD', coarseStatusId: 5, order: 4 },
  SUP_REVIEW: { code: 'SUP_REVIEW', label: 'Sup Review', group: 'SUPERVISOR', coarseStatusId: 3, order: 5 },
  SUP_KB: { code: 'SUP_KB', label: 'Sup KB', group: 'SUPERVISOR', coarseStatusId: 5, order: 6 },
  INTERNAL_APPROVE: { code: 'INTERNAL_APPROVE', label: 'Internal Approve', group: 'SUPERVISOR', coarseStatusId: 4, order: 7 },
  HOLD: { code: 'HOLD', label: 'Hold', group: 'PRODUCTION', coarseStatusId: null, order: 8 },
  INTERNAL_HOLD: { code: 'INTERNAL_HOLD', label: 'Internal Hold', group: 'PRODUCTION', coarseStatusId: null, order: 9 },
  OMIT: { code: 'OMIT', label: 'Omit', group: 'PRODUCTION', coarseStatusId: 1, order: 10 },
  CLIENT_REVIEW_PENDING: { code: 'CLIENT_REVIEW_PENDING', label: 'Client Review Pending', group: 'PRODUCTION', coarseStatusId: 4, order: 11 },
  CLIENT_KB: { code: 'CLIENT_KB', label: 'Client KB', group: 'CLIENT', coarseStatusId: 5, order: 12 },
  FINAL_APPROVE: { code: 'FINAL_APPROVE', label: 'Final Approve', group: 'CLIENT', coarseStatusId: 4, order: 13 }
};

const VALID_WORKFLOW_CODES = new Set(Object.keys(WORKFLOW_STATES));

function getWorkflowLabel(code) {
  return WORKFLOW_STATES[code]?.label || code || 'Unassigned';
}

function coarseStatusIdToDefaultWorkflow(statusId) {
  const n = Number(statusId);
  switch (n) {
    case 1: return 'READY_TO_START';
    case 2: return 'IN_PROGRESS';
    case 3: return 'LEAD_REVIEW';
    case 4: return 'INTERNAL_APPROVE';
    case 5: return 'LEAD_KB';
    default: return 'READY_TO_START';
  }
}

function workflowStatusToCoarseStatusId(workflowStatus, fallbackCoarseStatusId = 1) {
  const def = WORKFLOW_STATES[workflowStatus];
  if (!def) return Number(fallbackCoarseStatusId) || 1;
  if (def.coarseStatusId !== null && def.coarseStatusId !== undefined) {
    return def.coarseStatusId;
  }
  const f = Number(fallbackCoarseStatusId);
  return Number.isFinite(f) && f >= 1 && f <= 5 ? f : 1;
}

function resolveEffectiveAssignmentWorkflow(assignmentRow) {
  if (!assignmentRow) return 'READY_TO_START';
  const rawWf = String(assignmentRow.WorkflowStatus || '').trim().toUpperCase();
  if (VALID_WORKFLOW_CODES.has(rawWf)) return rawWf;
  return coarseStatusIdToDefaultWorkflow(assignmentRow.StatusID);
}

/**
 * Authoritative derived TaskMaster.WorkflowStatus aggregation from TaskAssignment rows.
 * TaskAssignment is the primary workflow owner; TaskMaster.WorkflowStatus is always
 * derived deterministically so independent conflicting states cannot occur.
 */
function resolveAggregateTaskWorkflowState(assignmentRows = [], taskFallback = {}) {
  const taskRawWf = String(taskFallback.WorkflowStatus || '').trim().toUpperCase();

  if (!Array.isArray(assignmentRows) || assignmentRows.length === 0) {
    if (VALID_WORKFLOW_CODES.has(taskRawWf)) {
      return {
        workflowStatus: taskRawWf,
        coarseStatusId: workflowStatusToCoarseStatusId(taskRawWf, taskFallback.StatusID || 1),
        previousWorkflowStatus: taskFallback.PreviousWorkflowStatus || null
      };
    }
    if (Number(taskFallback.StatusID) === 4) {
      return { workflowStatus: 'INTERNAL_APPROVE', coarseStatusId: 4, previousWorkflowStatus: null };
    }
    return { workflowStatus: 'READY_TO_START', coarseStatusId: null, previousWorkflowStatus: null };
  }

  const normalized = assignmentRows.map((a) => ({
    workflowStatus: resolveEffectiveAssignmentWorkflow(a),
    coarseStatusId: Number(a.StatusID) || 1,
    previousWorkflowStatus: a.PreviousWorkflowStatus || null
  }));

  const active = normalized.filter((a) => a.workflowStatus !== 'OMIT');
  if (active.length === 0) {
    return {
      workflowStatus: 'OMIT',
      coarseStatusId: Number(taskFallback.StatusID) || 1,
      previousWorkflowStatus: taskFallback.PreviousWorkflowStatus || normalized[0]?.previousWorkflowStatus || null
    };
  }

  const statuses = active.map((a) => a.workflowStatus);
  const pickPrevious = () => {
    const withPrev = active.find((a) => a.previousWorkflowStatus);
    return withPrev ? withPrev.previousWorkflowStatus : (taskFallback.PreviousWorkflowStatus || null);
  };

  let aggWf = 'READY_TO_START';
  if (statuses.includes('CLIENT_KB')) aggWf = 'CLIENT_KB';
  else if (statuses.includes('SUP_KB')) aggWf = 'SUP_KB';
  else if (statuses.includes('LEAD_KB')) aggWf = 'LEAD_KB';
  else if (statuses.includes('IN_PROGRESS')) aggWf = 'IN_PROGRESS';
  else if (statuses.includes('LEAD_REVIEW')) aggWf = 'LEAD_REVIEW';
  else if (statuses.includes('SUP_REVIEW')) aggWf = 'SUP_REVIEW';
  else if (statuses.includes('READY_TO_START')) aggWf = 'READY_TO_START';
  else if (statuses.includes('HOLD')) aggWf = 'HOLD';
  else if (statuses.includes('INTERNAL_HOLD')) aggWf = 'INTERNAL_HOLD';
  else if (statuses.every((s) => s === 'FINAL_APPROVE')) aggWf = 'FINAL_APPROVE';
  else if (statuses.every((s) => s === 'CLIENT_REVIEW_PENDING' || s === 'FINAL_APPROVE')) aggWf = 'CLIENT_REVIEW_PENDING';
  else if (statuses.every((s) => s === 'INTERNAL_APPROVE' || s === 'CLIENT_REVIEW_PENDING' || s === 'FINAL_APPROVE')) aggWf = 'INTERNAL_APPROVE';

  // Coarse StatusID rollup preserves exact existing 1-5 invariants (4 ONLY when all active done)
  const coarseIds = active.map((a) => a.coarseStatusId);
  let coarseId = 1;
  if (coarseIds.every((s) => s === 4)) coarseId = 4;
  else if (coarseIds.includes(5)) coarseId = 5;
  else if (coarseIds.includes(2)) coarseId = 2;
  else if (coarseIds.includes(3)) coarseId = 3;
  else coarseId = 1;

  return {
    workflowStatus: aggWf,
    coarseStatusId: coarseId,
    previousWorkflowStatus: (aggWf === 'HOLD' || aggWf === 'INTERNAL_HOLD') ? pickPrevious() : null
  };
}

/**
 * Locks TaskMaster + TaskAssignments inside an open SQL transaction, derives the
 * authoritative aggregate WorkflowStatus and coarse StatusID, and syncs TaskMaster.
 */
async function syncTaskWorkflowInTx(transaction, taskId, actorUserId = null, extra = {}) {
  const tReq = new sql.Request(transaction).input('TaskId', sql.BigInt, taskId);
  const tRes = await tReq.query(`
    SELECT TaskID, StatusID, WorkflowStatus, PreviousWorkflowStatus, HoldReason, OmitReason
    FROM TaskMaster WITH (UPDLOCK, HOLDLOCK)
    WHERE TaskID = @TaskId
  `);
  const task = tRes.recordset?.[0];
  if (!task) return null;

  const aReq = new sql.Request(transaction).input('TaskId', sql.BigInt, taskId);
  const aRes = await aReq.query(`
    SELECT AssignmentID, StatusID, WorkflowStatus, PreviousWorkflowStatus, HoldReason, OmitReason
    FROM TaskAssignment WITH (UPDLOCK, HOLDLOCK)
    WHERE TaskID = @TaskId
    ORDER BY AssignmentID ASC
  `);
  const assignments = aRes.recordset || [];

  const agg = resolveAggregateTaskWorkflowState(assignments, {
    StatusID: task.StatusID,
    WorkflowStatus: extra.unassignedWorkflowStatus || task.WorkflowStatus,
    PreviousWorkflowStatus: extra.unassignedPreviousWorkflowStatus !== undefined ? extra.unassignedPreviousWorkflowStatus : task.PreviousWorkflowStatus
  });

  const updReq = new sql.Request(transaction)
    .input('TaskId', sql.BigInt, taskId)
    .input('StatusID', sql.BigInt, agg.coarseStatusId)
    .input('WorkflowStatus', sql.VarChar(40), agg.workflowStatus)
    .input('PreviousWorkflowStatus', sql.VarChar(40), agg.previousWorkflowStatus)
    .input('HoldReason', sql.NVarChar(1000), extra.holdReason !== undefined ? extra.holdReason : ((agg.workflowStatus === 'HOLD' || agg.workflowStatus === 'INTERNAL_HOLD') ? task.HoldReason : null))
    .input('OmitReason', sql.NVarChar(1000), extra.omitReason !== undefined ? extra.omitReason : (agg.workflowStatus === 'OMIT' ? task.OmitReason : task.OmitReason))
    .input('UpdatedBy', sql.BigInt, actorUserId || null);

  await updReq.query(`
    UPDATE TaskMaster
    SET StatusID = @StatusID,
        WorkflowStatus = @WorkflowStatus,
        PreviousWorkflowStatus = @PreviousWorkflowStatus,
        HoldReason = @HoldReason,
        OmitReason = @OmitReason,
        WorkflowUpdatedBy = ISNULL(@UpdatedBy, WorkflowUpdatedBy),
        WorkflowUpdatedAt = GETDATE(),
        ModifiedBy = ISNULL(@UpdatedBy, ModifiedBy),
        ModifiedDate = SYSDATETIME()
    WHERE TaskID = @TaskId
  `);

  return {
    previousTaskStatusId: task.StatusID !== null && task.StatusID !== undefined ? Number(task.StatusID) : null,
    previousTaskWorkflowStatus: task.WorkflowStatus || coarseStatusIdToDefaultWorkflow(task.StatusID),
    newTaskStatusId: agg.coarseStatusId,
    newTaskWorkflowStatus: agg.workflowStatus,
    assignments
  };
}

/**
 * Appends immutable audit event to TaskWorkflowAuditLog and coarse status changes to TaskHistory.
 */
async function recordWorkflowAuditInTx(transaction, {
  shotId = null,
  taskId,
  assignmentId = null,
  actorUserId,
  actorRole = null,
  targetArtistUserId = null,
  actionName,
  previousWorkflowStatus = null,
  newWorkflowStatus,
  previousCoarseStatusId = null,
  newCoarseStatusId = null,
  reviewId = null,
  reworkId = null,
  clientSubmissionId = null,
  remarks = null
}) {
  await new sql.Request(transaction)
    .input('ShotID', sql.BigInt, shotId || null)
    .input('TaskID', sql.BigInt, taskId)
    .input('AssignmentID', sql.BigInt, assignmentId || null)
    .input('ActorUserID', sql.BigInt, actorUserId)
    .input('ActorRole', sql.VarChar(60), actorRole || null)
    .input('TargetArtistUserID', sql.BigInt, targetArtistUserId || null)
    .input('ActionName', sql.VarChar(60), actionName)
    .input('PreviousWorkflowStatus', sql.VarChar(40), previousWorkflowStatus || null)
    .input('NewWorkflowStatus', sql.VarChar(40), newWorkflowStatus)
    .input('ReviewID', sql.BigInt, reviewId || null)
    .input('ReworkID', sql.BigInt, reworkId || null)
    .input('ClientSubmissionID', sql.BigInt, clientSubmissionId || null)
    .input('Remarks', sql.NVarChar(2000), remarks ? String(remarks).trim().slice(0, 2000) : null)
    .query(`
      INSERT INTO TaskWorkflowAuditLog (
        ShotID, TaskID, AssignmentID, ActorUserID, ActorRole, TargetArtistUserID,
        ActionName, PreviousWorkflowStatus, NewWorkflowStatus,
        ReviewID, ReworkID, ClientSubmissionID, Remarks, CreatedAt
      )
      VALUES (
        @ShotID, @TaskID, @AssignmentID, @ActorUserID, @ActorRole, @TargetArtistUserID,
        @ActionName, @PreviousWorkflowStatus, @NewWorkflowStatus,
        @ReviewID, @ReworkID, @ClientSubmissionID, @Remarks, GETDATE()
      )
    `);

  if (newCoarseStatusId !== null && newCoarseStatusId !== undefined) {
    const note = `[${actionName}: ${previousWorkflowStatus || '-'} -> ${newWorkflowStatus}] ${remarks || ''}`.trim().slice(0, 500);
    await logTaskHistory(transaction, taskId, previousCoarseStatusId, newCoarseStatusId, actorUserId, note);
  }
}

module.exports = {
  WORKFLOW_STATES,
  VALID_WORKFLOW_CODES,
  getWorkflowLabel,
  coarseStatusIdToDefaultWorkflow,
  workflowStatusToCoarseStatusId,
  resolveEffectiveAssignmentWorkflow,
  resolveAggregateTaskWorkflowState,
  syncTaskWorkflowInTx,
  recordWorkflowAuditInTx
};
