const { sql } = require('../config/db');

const STATUS_NAME_MAP = {
  1: 'Assigned',
  2: 'In Progress',
  3: 'Review',
  4: 'Completed',
  5: 'Rework'
};

/**
 * Authoritative Task Status-Resolution Rule:
 * - Unassigned task (0 assignments): Completed (4) if manually marked Completed, otherwise null (Unassigned).
 * - Multi/single assigned task:
 *   - Completed (4) ONLY when ALL assignments have StatusID === 4.
 *   - Otherwise, active work precedence across remaining non-completed assignments:
 *       Rework (5) > In Progress (2) > Review (3) > Assigned (1)
 */
function resolveEffectiveTaskStatusId(assignmentStatusIds = [], fallbackMasterStatusId = null) {
  if (!Array.isArray(assignmentStatusIds) || assignmentStatusIds.length === 0) {
    return Number(fallbackMasterStatusId) === 4 ? 4 : null;
  }

  const normalized = assignmentStatusIds.map((s) => {
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? n : 1;
  });

  if (normalized.every((s) => s === 4)) {
    return 4;
  }
  if (normalized.includes(5)) {
    return 5;
  }
  if (normalized.includes(2)) {
    return 2;
  }
  if (normalized.includes(3)) {
    return 3;
  }
  return 1;
}

/**
 * Shared SQL expression matching resolveEffectiveTaskStatusId() identically.
 * Expects rollupAlias to expose AssignmentCount, PendingAssigns, ReworkAssigns, InProgressAssigns, ReviewAssigns.
 */
function effectiveTaskStatusIdSql(taskAlias = 't', rollupAlias = 'ta') {
  return `CASE
    WHEN ISNULL(${rollupAlias}.AssignmentCount, 0) = 0 AND ${taskAlias}.StatusID = 4 THEN 4
    WHEN ISNULL(${rollupAlias}.AssignmentCount, 0) = 0 THEN NULL
    WHEN ${rollupAlias}.PendingAssigns = 0 THEN 4
    WHEN ${rollupAlias}.ReworkAssigns > 0 THEN 5
    WHEN ${rollupAlias}.InProgressAssigns > 0 THEN 2
    WHEN ${rollupAlias}.ReviewAssigns > 0 THEN 3
    ELSE 1
  END`;
}

/**
 * Shared TaskAssignment aggregation columns for status rollups (zero extra table scans when
 * embedded inside existing TaskAssignment GROUP BY subqueries).
 */
const TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL = `
  COUNT(AssignmentID) AS AssignmentCount,
  SUM(CASE WHEN ISNULL(StatusID, 1) != 4 THEN 1 ELSE 0 END) AS PendingAssigns,
  SUM(CASE WHEN StatusID = 5 THEN 1 ELSE 0 END) AS ReworkAssigns,
  SUM(CASE WHEN StatusID = 2 THEN 1 ELSE 0 END) AS InProgressAssigns,
  SUM(CASE WHEN StatusID = 3 THEN 1 ELSE 0 END) AS ReviewAssigns
`;

/**
 * Synchronizes TaskMaster.StatusID with its TaskAssignment rows inside an open SQL transaction.
 */
async function syncTaskMasterStatusInTx(transaction, taskId, modifiedByUserId = null) {
  const taskReq = new sql.Request(transaction);
  taskReq.input('TaskId', sql.BigInt, taskId);
  const taskRes = await taskReq.query(`
    SELECT StatusID
    FROM TaskMaster WITH (UPDLOCK, HOLDLOCK)
    WHERE TaskID = @TaskId
  `);

  const previousStatusId = taskRes.recordset?.[0]?.StatusID ?? null;

  const assignReq = new sql.Request(transaction);
  assignReq.input('TaskId', sql.BigInt, taskId);
  const assignRes = await assignReq.query(`
    SELECT AssignmentID, StatusID, WorkflowStatus, PreviousWorkflowStatus
    FROM TaskAssignment WITH (UPDLOCK, HOLDLOCK)
    WHERE TaskID = @TaskId
  `);

  const rows = assignRes.recordset || [];
  const statuses = rows.map((r) => r.StatusID);
  const newStatusId = resolveEffectiveTaskStatusId(statuses, previousStatusId);
  const pendingCount = statuses.filter((s) => Number(s || 1) !== 4).length;
  const allCompleted = statuses.length > 0 ? pendingCount === 0 : Number(previousStatusId) === 4;

  const { resolveAggregateTaskWorkflowState } = require('./taskWorkflowHelper');
  const agg = resolveAggregateTaskWorkflowState(rows, {
    StatusID: newStatusId,
    WorkflowStatus: null,
    PreviousWorkflowStatus: null
  });

  const prevNorm = previousStatusId !== null && previousStatusId !== undefined ? Number(previousStatusId) : null;
  const updateReq = new sql.Request(transaction);
  updateReq.input('TaskId', sql.BigInt, taskId);
  updateReq.input('StatusID', sql.BigInt, newStatusId);
  updateReq.input('WorkflowStatus', sql.VarChar(40), agg.workflowStatus);
  updateReq.input('ModifiedBy', sql.BigInt, modifiedByUserId || null);
  await updateReq.query(`
    UPDATE TaskMaster
    SET StatusID = @StatusID,
        WorkflowStatus = CASE WHEN COL_LENGTH('dbo.TaskMaster', 'WorkflowStatus') IS NOT NULL AND ISNULL(WorkflowStatus, '') <> 'OMIT' THEN @WorkflowStatus ELSE WorkflowStatus END,
        ModifiedBy = ISNULL(@ModifiedBy, ModifiedBy),
        ModifiedDate = SYSDATETIME()
    WHERE TaskID = @TaskId
  `);

  return {
    previousStatusId: prevNorm,
    newStatusId,
    newWorkflowStatus: agg.workflowStatus,
    allCompleted,
    pendingCount
  };
}

module.exports = {
  STATUS_NAME_MAP,
  resolveEffectiveTaskStatusId,
  effectiveTaskStatusIdSql,
  TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL,
  syncTaskMasterStatusInTx
};
