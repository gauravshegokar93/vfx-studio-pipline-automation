const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/authMiddleware');
const { sql, config } = require('../config/db');
const { logTaskHistory, createNotification } = require('../utils/historyHelper');
const { syncTaskMasterStatusInTx } = require('../utils/taskStatusHelper');
const { recordWorkflowAuditInTx, coarseStatusIdToDefaultWorkflow } = require('../utils/taskWorkflowHelper');
const unifiedReviewWorkflowService = require('../services/unifiedReviewWorkflowService');
const clientWorkflowService = require('../services/clientWorkflowService');

const REVIEWER_ROLES = ['Super Admin', 'Admin', 'Production Head', 'Department Supervisor', 'Team Lead', 'QC Artist', 'Lead'];
const STUDIO_MANAGEMENT_ROLES = ['Super Admin', 'Admin', 'Production Head', 'Project Manager'];

// Helper: Determine Lead department and mapped workflow stage
async function getLeadDepartment(pool, reqUser) {
  if (!reqUser) return null;
  const isLead = ['Team Lead', 'Lead', 'Department Supervisor', 'QC Artist'].includes(reqUser.roleName);
  if (!isLead) return null;

  let deptName = reqUser.departmentName;
  let deptId = reqUser.departmentId;

  if ((!deptName || !deptId) && reqUser.userId) {
    try {
      const res = await pool.request()
        .input('UserId', sql.BigInt, reqUser.userId)
        .query(`
          SELECT dm.DepartmentId, dm.DepartmentName
          FROM UserMaster um
          LEFT JOIN DepartmentMaster dm ON um.HomeDepartmentId = dm.DepartmentId
          WHERE um.UserId = @UserId
        `);
      if (res.recordset.length > 0) {
        deptId = res.recordset[0].DepartmentId;
        deptName = res.recordset[0].DepartmentName;
      }
    } catch (e) {
      console.error('[getLeadDepartment] Error fetching dept:', e);
    }
  }

  let stageId = null;
  const cleanName = (deptName || '').trim().toLowerCase();
  const numericDeptId = Number(deptId);

  if (numericDeptId === 9 || cleanName === 'roto') stageId = 1;
  else if (numericDeptId === 10 || cleanName === 'paint') stageId = 2;
  else if (numericDeptId === 11 || cleanName === 'comp' || cleanName === 'compositing') stageId = 3;
  else if (numericDeptId === 12 || cleanName === 'cg') stageId = 4;

  return { deptId, deptName, stageId };
}

function securedReviewer(handler) {
  return authMiddleware(REVIEWER_ROLES, handler);
}

function securedAny(handler) {
  return authMiddleware(['Super Admin', 'Admin', 'Production Head', 'Department Supervisor', 'Team Lead', 'QC Artist', 'Lead', 'Artist'], handler);
}

/**
 * 1. POST /api/tasks/:id/submit-review
 * Artist submits an assigned task (Status 2: In Progress, or Status 5: Rework) for review.
 * Closes active TimeLog if present, creates TaskReview ('Submitted'), sets TaskAssignment.StatusID = 3 ('Review').
 */
async function submitTaskForReview(req, res) {
  try {
    const taskId = parseInt(req.params.id, 10);
    const authUserId = parseInt(req.user?.userId, 10);
    const { remarks } = req.body || {};

    if (isNaN(taskId) || taskId <= 0) {
      return res.status(400).json({ error: 'INVALID_TASK_ID', message: 'Task ID must be a positive integer.' });
    }
    if (isNaN(authUserId) || authUserId <= 0) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid authenticated user.' });
    }

    const pool = await sql.connect(config);
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
      // Serialize with Start/Pause operations for this artist using per-artist applock
      const lockReq = new sql.Request(transaction);
      lockReq.input('Resource', sql.NVarChar(100), `TIMELOG_USER_${authUserId}`);
      const lockRes = await lockReq.query(`
        DECLARE @LockResult INT;
        EXEC @LockResult = sp_getapplock
          @Resource = @Resource,
          @LockMode = 'Exclusive',
          @LockOwner = 'Transaction',
          @LockTimeout = 5000;
        SELECT @LockResult AS lockResult;
      `);
      if ((lockRes.recordset?.[0]?.lockResult ?? -1) < 0) {
        await transaction.rollback();
        return res.status(409).json({ error: 'CONCURRENT_TIMER_LOCK', message: 'Concurrent timer operation in progress. Please retry.' });
      }

      // 1. Lock and validate TaskAssignment & TaskMaster
      const taskReq = new sql.Request(transaction);
      taskReq.input('TaskId', sql.BigInt, taskId);
      taskReq.input('AuthUserId', sql.BigInt, authUserId);

      const taskRes = await taskReq.query(`
        SELECT
          t.TaskID,
          t.TaskCode,
          t.TaskName,
          t.ShotID,
          t.WorkflowStageID,
          t.StatusID AS TaskStatusID,
          t.WorkflowStatus AS TaskWorkflowStatus,
          ta.AssignmentID,
          ta.StatusID AS AssignmentStatusID,
          ta.WorkflowStatus AS AssignmentWorkflowStatus,
          ta.AssignedBy AS AssignedByUserID,
          st.StatusName AS AssignmentStatusName
        FROM TaskAssignment ta WITH (UPDLOCK, HOLDLOCK)
        INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
        LEFT JOIN StatusMaster st ON ta.StatusID = st.StatusId
        WHERE ta.TaskID = @TaskId AND ta.UserID = @AuthUserId
          AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
      `);

      if (!taskRes.recordset || taskRes.recordset.length === 0) {
        await transaction.rollback();
        return res.status(404).json({ error: 'TASK_NOT_FOUND', message: `Task ${taskId} not found, inactive, or not assigned to you.` });
      }

      const assignment = taskRes.recordset[0];
      const statusIdNum = parseInt(assignment.AssignmentStatusID, 10);
      const currWf = assignment.AssignmentWorkflowStatus || coarseStatusIdToDefaultWorkflow(statusIdNum);
      if (['HOLD', 'INTERNAL_HOLD', 'OMIT'].includes(currWf)) {
        await transaction.rollback();
        return res.status(409).json({ error: 'WORKFLOW_BLOCKED', message: `Task cannot be submitted while in ${currWf} status.` });
      }

      if (statusIdNum === 4 || assignment.AssignmentStatusName === 'Completed') {
        await transaction.rollback();
        return res.status(400).json({ error: 'TASK_ALREADY_COMPLETED', message: 'Your assignment is already completed.' });
      }

      if (statusIdNum === 3 || assignment.AssignmentStatusName === 'Review') {
        await transaction.rollback();
        return res.status(400).json({ error: 'INVALID_STATUS_TRANSITION', message: 'Your assignment is already submitted for review.' });
      }

      if (statusIdNum !== 2 && statusIdNum !== 5) {
        await transaction.rollback();
        return res.status(400).json({
          error: 'INVALID_STATUS_TRANSITION',
          message: `Assignment must be in In Progress (2) or Rework (5) status to submit for review. Current status: ${assignment.AssignmentStatusName || statusIdNum}.`
        });
      }

      // 2. Check & close active TimeLog for the submitting artist on this task
      const closeLogReq = new sql.Request(transaction);
      closeLogReq.input('TaskId', sql.BigInt, taskId);
      closeLogReq.input('UserId', sql.BigInt, authUserId);

      await closeLogReq.query(`
        DECLARE @Now DATETIME2 = GETDATE();
        UPDATE TimeLog
        SET EndTime = @Now,
            HoursWorked = CASE
              WHEN DATEDIFF(SECOND, StartTime, @Now) <= 0 THEN 0.00
              WHEN CAST(DATEDIFF(SECOND, StartTime, @Now) AS DECIMAL(10,2)) / 3600.00 < 0.01 THEN 0.01
              ELSE ROUND(CAST(DATEDIFF(SECOND, StartTime, @Now) AS DECIMAL(10,2)) / 3600.00, 2)
            END
        WHERE TaskID = @TaskId AND UserID = @UserId AND EndTime IS NULL;
      `);

      // 3. Create TaskReview row ('Submitted') attributed cleanly to exact AssignmentID
      const reviewReq = new sql.Request(transaction);
      reviewReq.input('TaskId', sql.BigInt, taskId);
      reviewReq.input('AssignmentId', sql.BigInt, assignment.AssignmentID);
      reviewReq.input('PrevWf', sql.VarChar(40), currWf);
      reviewReq.input('Remarks', sql.VarChar(500), remarks || 'Submitted for review');

      const reviewRes = await reviewReq.query(`
        INSERT INTO TaskReview (TaskID, AssignmentID, ReviewerID, ReviewDate, ReviewStatus, ReviewStage, PreviousWorkflowStatus, NewWorkflowStatus, Rating, Remarks)
        OUTPUT INSERTED.ReviewID, INSERTED.ReviewDate
        VALUES (@TaskId, @AssignmentId, NULL, GETDATE(), 'Submitted', 'LEAD', @PrevWf, 'LEAD_REVIEW', NULL, @Remarks)
      `);
      const insertedReviewId = Number(reviewRes.recordset[0].ReviewID);

      // 4. Update TaskAssignment StatusID = 3 and WorkflowStatus = LEAD_REVIEW
      const updateReq = new sql.Request(transaction);
      updateReq.input('AssignmentId', sql.BigInt, assignment.AssignmentID);
      updateReq.input('By', sql.BigInt, authUserId);
      await updateReq.query(`
        UPDATE TaskAssignment
        SET StatusID = 3,
            WorkflowStatus = 'LEAD_REVIEW',
            WorkflowUpdatedBy = @By,
            WorkflowUpdatedAt = GETDATE()
        WHERE AssignmentID = @AssignmentId
      `);

      // 4b. Synchronize TaskMaster StatusID & WorkflowStatus with all active assignments on this task
      const syncRes = await syncTaskMasterStatusInTx(transaction, taskId, authUserId);

      // 5. Log Audit Trail & History
      await recordWorkflowAuditInTx(transaction, {
        shotId: assignment.ShotID,
        taskId,
        assignmentId: assignment.AssignmentID,
        actorUserId: authUserId,
        actorRole: req.user?.roleName || 'Artist',
        targetArtistUserId: authUserId,
        actionName: 'SUBMIT_LEAD_REVIEW',
        previousWorkflowStatus: currWf,
        newWorkflowStatus: 'LEAD_REVIEW',
        previousCoarseStatusId: statusIdNum,
        newCoarseStatusId: 3,
        reviewId: insertedReviewId,
        remarks: remarks || 'Submitted for Lead Review'
      });

      // Notify AssignedBy user + all active Team Leads in the submitting artist's department stage
      try {
        const usersToNotify = new Set();
        if (assignment.AssignedByUserID) {
          usersToNotify.add(Number(assignment.AssignedByUserID));
        }

        const leadsReq = new sql.Request(transaction);
        leadsReq.input('StageId', sql.BigInt, assignment.WorkflowStageID);
        const leadsRes = await leadsReq.query(`
          SELECT um.UserId
          FROM UserMaster um
          JOIN RoleMaster rm ON um.RoleId = rm.RoleId
          WHERE rm.RoleName IN ('Team Lead', 'Lead', 'Department Supervisor')
            AND um.IsActive = 1
            AND (
              (um.HomeDepartmentId = 9 AND @StageId = 1) OR
              (um.HomeDepartmentId = 10 AND @StageId = 2) OR
              (um.HomeDepartmentId = 11 AND @StageId = 3) OR
              (um.HomeDepartmentId = 12 AND @StageId = 4)
            )
        `);

        if (leadsRes.recordset && leadsRes.recordset.length > 0) {
          leadsRes.recordset.forEach(lead => usersToNotify.add(Number(lead.UserId)));
        }

        for (const uid of usersToNotify) {
          await createNotification(
            transaction,
            uid,
            'REVIEW_SUBMITTED',
            'Task Submitted',
            `Task ${assignment.TaskCode} was submitted for review by an artist.`,
            taskId
          );
        }
      } catch (notifErr) {
        console.error('[submitTaskForReview] Error notifying leads:', notifErr);
      }

      await transaction.commit();

      const newReview = reviewRes.recordset[0];
      return res.status(200).json({
        success: true,
        message: 'Task submitted for review successfully.',
        reviewId: newReview.ReviewID,
        taskId: taskId,
        statusId: 3,
        reviewStatus: 'Pending',
        lockReleased: true,
        taskStatusId: syncRes.newStatusId,
        submissionDate: newReview.ReviewDate
      });
    } catch (txErr) {
      await transaction.rollback();
      throw txErr;
    }
  } catch (err) {
    console.error('[submitTaskForReview] Error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Failed to submit task for review.', details: err.message });
  }
}

/**
 * 2. GET /api/reviews/queue
 * Fetch all tasks currently in status 3 (Review) for Reviewers.
 * - Team Leads and Department Supervisors are strictly scoped to their department's workflow stage.
 * - Studio Management (Super Admin, Admin, Production Head, Project Manager) can view all departments
 *   and optionally filter by stageId query parameter.
 */
async function getReviewQueue(req, res) {
  try {
    const { stageFilter, stageId, projectId, search } = req.query || {};
    const data = await unifiedReviewWorkflowService.getUnifiedReviewQueue({
      stageFilter: stageFilter || 'all',
      deptStageId: stageId || 'all',
      projectId: projectId || 'all',
      search: search || ''
    }, req.user);
    return res.status(200).json(data);
  } catch (err) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({ error: err.code || 'ERROR', message: err.message });
    }
    console.error('[getReviewQueue] Error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Failed to fetch review queue.', details: err.message });
  }
}

/**
 * 3. GET /api/tasks/:id/reviews
 * Return chronological review and rework history for a given task.
 */
async function getTaskReviews(req, res) {
  try {
    const taskId = parseInt(req.params.id, 10);
    if (isNaN(taskId) || taskId <= 0) {
      return res.status(400).json({ error: 'INVALID_TASK_ID', message: 'Task ID must be a positive integer.' });
    }

    const pool = await sql.connect(config);
    const reqDb = pool.request();
    reqDb.input('TaskId', sql.BigInt, taskId);

    const reviewsRes = await reqDb.query(`
      SELECT
        tr.ReviewID AS reviewId,
        tr.TaskID AS taskId,
        tr.ReviewerID AS reviewerId,
        ru.FullName AS reviewerName,
        tr.ReviewDate AS reviewDate,
        tr.ReviewStatus AS reviewStatus,
        tr.Rating AS rating,
        tr.Remarks AS remarks,
        NULL AS artistName
      FROM TaskReview tr
      LEFT JOIN UserMaster ru ON tr.ReviewerID = ru.UserId
      WHERE tr.TaskID = @TaskId
      ORDER BY tr.ReviewID ASC
    `);

    const reworksRes = await reqDb.query(`
      SELECT
        rw.ReworkID AS reworkId,
        rw.TaskID AS taskId,
        rw.RequestedBy AS requestedBy,
        requ.FullName AS requestedByName,
        rw.RequestedDate AS requestedDate,
        rw.Reason AS reason,
        rw.ReviewID AS reviewId,
        rw.AssignedToUserID AS assignedToUserId,
        au.FullName AS assignedToUserName,
        rw.AssignedByUserID AS assignedByUserId,
        rw.ReworkRound AS reworkRound,
        rw.PreviousWorkedMinutes AS previousWorkedMinutes,
        rw.AdditionalWorkedMinutes AS additionalWorkedMinutes,
        rw.TotalWorkedMinutes AS totalWorkedMinutes,
        rw.ReviewerRemarks AS reviewerRemarks,
        rw.IsCompleted AS isCompleted,
        rw.CreatedDate AS createdDate
      FROM TaskRework rw
      LEFT JOIN UserMaster requ ON rw.RequestedBy = requ.UserId
      LEFT JOIN UserMaster au ON rw.AssignedToUserID = au.UserId
      WHERE rw.TaskID = @TaskId
      ORDER BY rw.ReworkID ASC
    `);

    return res.status(200).json({
      success: true,
      taskId,
      reviews: reviewsRes.recordset,
      reworks: reworksRes.recordset
    });
  } catch (err) {
    console.error('[getTaskReviews] Error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Failed to fetch task review history.', details: err.message });
  }
}

/**
 * 4. POST /api/reviews/:reviewId/approve
 * Reviewer approves a submitted review. 'reviewId' in the URL is actually the AssignmentID.
 * Updates TaskAssignment.StatusID = 4 ('Completed').
 * Optionally updates TaskReview ('Approved') and TaskMaster.StatusID = 4 if all assignments are done.
 */
async function approveReview(req, res) {
  try {
    const assignmentId = parseInt(req.params.reviewId, 10);
    const authUserId = parseInt(req.user?.userId, 10);
    const { rating, remarks } = req.body || {};

    if (isNaN(assignmentId) || assignmentId <= 0) {
      return res.status(400).json({ error: 'INVALID_REVIEW_ID', message: 'Review ID (AssignmentID) must be a positive integer.' });
    }
    if (isNaN(authUserId) || authUserId <= 0) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid authenticated user.' });
    }

    const pool = await sql.connect(config);
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
      // 1. Lock and fetch TaskAssignment
      const assignReq = new sql.Request(transaction);
      assignReq.input('AssignmentId', sql.BigInt, assignmentId);

      const assignRes = await assignReq.query(`
        SELECT ta.AssignmentID, ta.TaskID, ta.UserID, ta.StatusID AS AssignmentStatusID,
               t.TaskCode, t.StatusID AS TaskStatusID, t.WorkflowStageID
        FROM TaskAssignment ta WITH (UPDLOCK, HOLDLOCK)
        INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
        WHERE ta.AssignmentID = @AssignmentId
      `);

      if (!assignRes.recordset || assignRes.recordset.length === 0) {
        await transaction.rollback();
        return res.status(404).json({ error: 'ASSIGNMENT_NOT_FOUND', message: `Review/Assignment ${assignmentId} not found.` });
      }

      const assignment = assignRes.recordset[0];

      // Enforce department authorization for non-studio-management roles
      const isStudioManagement = STUDIO_MANAGEMENT_ROLES.includes(req.user?.roleName);
      if (!isStudioManagement) {
        const leadDept = await getLeadDepartment(pool, req.user);
        if (!leadDept || !leadDept.stageId || Number(leadDept.stageId) !== Number(assignment.WorkflowStageID)) {
          await transaction.rollback();
          return res.status(403).json({
            error: 'FORBIDDEN',
            message: `Forbidden: You can only approve reviews within your assigned department (${leadDept?.deptName || 'unassigned'}).`
          });
        }
      }

      const statusIdNum = parseInt(assignment.AssignmentStatusID, 10);
      if (statusIdNum !== 3) {
        await transaction.rollback();
        return res.status(409).json({
          error: 'INVALID_STATUS_TRANSITION',
          message: `Assignment ${assignmentId} is not in Review status (Current status ID: ${assignment.AssignmentStatusID}).`
        });
      }

      // 2. Update TaskAssignment StatusID = 4 (Completed) & WorkflowStatus = INTERNAL_APPROVE
      const updateAssignReq = new sql.Request(transaction);
      updateAssignReq.input('AssignmentId', sql.BigInt, assignmentId);
      updateAssignReq.input('By', sql.BigInt, authUserId);
      await updateAssignReq.query(`
        UPDATE TaskAssignment
        SET StatusID = 4,
            WorkflowStatus = 'INTERNAL_APPROVE',
            WorkflowUpdatedBy = @By,
            WorkflowUpdatedAt = GETDATE()
        WHERE AssignmentID = @AssignmentId
      `);

      // Auto-close active TimeLog for this approved artist assignment
      const closeAssigneeLogReq = new sql.Request(transaction);
      closeAssigneeLogReq.input('TaskId', sql.BigInt, assignment.TaskID);
      closeAssigneeLogReq.input('UserId', sql.BigInt, assignment.UserID);
      await closeAssigneeLogReq.query(`
        DECLARE @Now DATETIME2 = GETDATE();
        UPDATE TimeLog
        SET EndTime = @Now,
            HoursWorked = CASE
              WHEN DATEDIFF(SECOND, StartTime, @Now) <= 0 THEN 0.00
              WHEN CAST(DATEDIFF(SECOND, StartTime, @Now) AS DECIMAL(10,2)) / 3600.00 < 0.01 THEN 0.01
              ELSE ROUND(CAST(DATEDIFF(SECOND, StartTime, @Now) AS DECIMAL(10,2)) / 3600.00, 2)
            END
        WHERE TaskID = @TaskId AND UserID = @UserId AND EndTime IS NULL;
      `);

      // 3. Try to update pending TaskReview for this exact AssignmentID (falling back to NULL AssignmentID only for legacy rows)
      const updateRevReq = new sql.Request(transaction);
      updateRevReq.input('TaskId', sql.BigInt, assignment.TaskID);
      updateRevReq.input('AssignmentId', sql.BigInt, assignmentId);
      updateRevReq.input('ReviewerId', sql.BigInt, authUserId);
      updateRevReq.input('Rating', sql.Int, rating ? parseInt(rating, 10) : null);
      updateRevReq.input('Remarks', sql.VarChar(500), remarks || 'Approved');

      await updateRevReq.query(`
        UPDATE TaskReview
        SET ReviewStatus = 'Approved',
            AssignmentID = ISNULL(AssignmentID, @AssignmentId),
            ReviewStage = ISNULL(ReviewStage, 'SUPERVISOR'),
            NewWorkflowStatus = 'INTERNAL_APPROVE',
            ReviewerID = @ReviewerId,
            ReviewDate = GETDATE(),
            Rating = @Rating,
            Remarks = @Remarks
        WHERE ReviewID = (
          SELECT TOP 1 ReviewID FROM TaskReview
          WHERE TaskID = @TaskId AND ReviewStatus = 'Submitted'
            AND (AssignmentID = @AssignmentId OR AssignmentID IS NULL)
          ORDER BY CASE WHEN AssignmentID = @AssignmentId THEN 0 ELSE 1 END ASC, ReviewID ASC
        )
      `);

      // 3b. Mark open TaskRework rows for this artist as completed while preserving full history
      const closeRewReq = new sql.Request(transaction);
      closeRewReq.input('TaskId', sql.BigInt, assignment.TaskID);
      closeRewReq.input('UserId', sql.BigInt, assignment.UserID);
      await closeRewReq.query(`
        UPDATE TaskRework
        SET IsCompleted = 1,
            ReworkEndTime = ISNULL(ReworkEndTime, GETDATE()),
            StatusID = 4
        WHERE TaskID = @TaskId
          AND AssignedToUserID = @UserId
          AND ISNULL(IsCompleted, 0) = 0
          AND ISNULL(IsDeleted, 0) = 0;
      `);

      // 4. Synchronize TaskMaster StatusID via shared authoritative rule (4 only if ALL assignments are Completed)
      const syncRes = await syncTaskMasterStatusInTx(transaction, assignment.TaskID, authUserId);

      if (syncRes.allCompleted) {
        // Close any remaining open TimeLogs on this task as the entire task is now Completed
        const closeAllTaskLogsReq = new sql.Request(transaction);
        closeAllTaskLogsReq.input('TaskId', sql.BigInt, assignment.TaskID);
        await closeAllTaskLogsReq.query(`
          DECLARE @Now DATETIME2 = GETDATE();
          UPDATE TimeLog
          SET EndTime = @Now,
              HoursWorked = CASE
                WHEN DATEDIFF(SECOND, StartTime, @Now) <= 0 THEN 0.00
                WHEN CAST(DATEDIFF(SECOND, StartTime, @Now) AS DECIMAL(10,2)) / 3600.00 < 0.01 THEN 0.01
                ELSE ROUND(CAST(DATEDIFF(SECOND, StartTime, @Now) AS DECIMAL(10,2)) / 3600.00, 2)
              END
          WHERE TaskID = @TaskId AND EndTime IS NULL;
        `);
      }

      // 5. Log History & Notify
      await logTaskHistory(transaction, assignment.TaskID, assignment.TaskStatusID, syncRes.newStatusId, authUserId, remarks || 'Approved an artist assignment');
      if (assignment.UserID) {
        await createNotification(transaction, assignment.UserID, 'TASK_APPROVED', 'Task Approved', `Your task assignment for ${assignment.TaskCode} was approved.`, assignment.TaskID);
      }

      await transaction.commit();

      return res.status(200).json({
        success: true,
        message: 'Task review approved successfully. Assignment is now Completed.',
        reviewId: assignmentId,
        taskId: assignment.TaskID,
        statusId: 4
      });
    } catch (txErr) {
      await transaction.rollback();
      throw txErr;
    }
  } catch (err) {
    console.error('[approveReview] Error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Failed to approve review.', details: err.message });
  }
}

/**
 * 5. POST /api/reviews/:reviewId/rework
 * Reviewer requests rework on a submitted review. 'reviewId' in the URL is AssignmentID.
 * Updates TaskAssignment.StatusID = 5 ('Rework').
 * Creates TaskRework and sets TaskMaster.StatusID = 5 ('Rework').
 */
async function requestRework(req, res) {
  try {
    const assignmentId = parseInt(req.params.reviewId, 10);
    const authUserId = parseInt(req.user?.userId, 10);
    const { reason, reviewerRemarks } = req.body || {};

    if (isNaN(assignmentId) || assignmentId <= 0) {
      return res.status(400).json({ error: 'INVALID_REVIEW_ID', message: 'Review ID (AssignmentID) must be a positive integer.' });
    }
    if (isNaN(authUserId) || authUserId <= 0) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid authenticated user.' });
    }
    if (!reason || typeof reason !== 'string' || reason.trim() === '') {
      return res.status(400).json({ error: 'REASON_REQUIRED', message: 'A valid reason is required when requesting rework.' });
    }

    const pool = await sql.connect(config);
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
      // 1. Lock and fetch TaskAssignment
      const assignReq = new sql.Request(transaction);
      assignReq.input('AssignmentId', sql.BigInt, assignmentId);

      const assignRes = await assignReq.query(`
        SELECT ta.AssignmentID, ta.TaskID, ta.UserID, ta.AssignedBy, ta.StatusID AS AssignmentStatusID,
               t.TaskCode, t.StatusID AS TaskStatusID, t.WorkflowStageID
        FROM TaskAssignment ta WITH (UPDLOCK, HOLDLOCK)
        INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
        WHERE ta.AssignmentID = @AssignmentId
      `);

      if (!assignRes.recordset || assignRes.recordset.length === 0) {
        await transaction.rollback();
        return res.status(404).json({ error: 'ASSIGNMENT_NOT_FOUND', message: `Review/Assignment ${assignmentId} not found.` });
      }

      const assignment = assignRes.recordset[0];
      const taskId = assignment.TaskID;

      // Enforce department authorization for non-studio-management roles
      const isStudioManagement = STUDIO_MANAGEMENT_ROLES.includes(req.user?.roleName);
      if (!isStudioManagement) {
        const leadDept = await getLeadDepartment(pool, req.user);
        if (!leadDept || !leadDept.stageId || Number(leadDept.stageId) !== Number(assignment.WorkflowStageID)) {
          await transaction.rollback();
          return res.status(403).json({
            error: 'FORBIDDEN',
            message: `Forbidden: You can only request rework on tasks within your assigned department (${leadDept?.deptName || 'unassigned'}).`
          });
        }
      }

      const statusIdNum = parseInt(assignment.AssignmentStatusID, 10);
      if (statusIdNum !== 3) {
        await transaction.rollback();
        return res.status(409).json({
          error: 'INVALID_STATUS_TRANSITION',
          message: `Assignment ${assignmentId} is not in Review status (Current status ID: ${assignment.AssignmentStatusID}).`
        });
      }

      // 2. Update TaskAssignment to Rework (5) with explicit KB WorkflowStatus
      const kbSource = ['QC Artist', 'Production Head'].includes(req.user?.roleName) ? 'SUPERVISOR' : 'LEAD';
      const kbWf = kbSource === 'SUPERVISOR' ? 'SUP_KB' : 'LEAD_KB';
      const updateAssignReq = new sql.Request(transaction);
      updateAssignReq.input('AssignmentId', sql.BigInt, assignmentId);
      updateAssignReq.input('KbWf', sql.VarChar(40), kbWf);
      updateAssignReq.input('By', sql.BigInt, authUserId);
      await updateAssignReq.query(`
        UPDATE TaskAssignment
        SET StatusID = 5,
            WorkflowStatus = @KbWf,
            WorkflowUpdatedBy = @By,
            WorkflowUpdatedAt = GETDATE()
        WHERE AssignmentID = @AssignmentId
      `);

      // 3. Update pending TaskReview scoped to exact AssignmentID
      const updateRevReq = new sql.Request(transaction);
      updateRevReq.input('TaskId', sql.BigInt, taskId);
      updateRevReq.input('AssignmentId', sql.BigInt, assignmentId);
      updateRevReq.input('ReviewerId', sql.BigInt, authUserId);
      updateRevReq.input('RevStage', sql.VarChar(30), kbSource);
      updateRevReq.input('KbWf', sql.VarChar(40), kbWf);
      updateRevReq.input('Remarks', sql.VarChar(500), reviewerRemarks || reason);

      const updateRevRes = await updateRevReq.query(`
        UPDATE TaskReview
        SET ReviewStatus = 'Rework',
            AssignmentID = ISNULL(AssignmentID, @AssignmentId),
            ReviewStage = ISNULL(ReviewStage, @RevStage),
            NewWorkflowStatus = @KbWf,
            ReviewerID = @ReviewerId,
            ReviewDate = GETDATE(),
            Remarks = @Remarks
        OUTPUT INSERTED.ReviewID
        WHERE ReviewID = (
          SELECT TOP 1 ReviewID FROM TaskReview
          WHERE TaskID = @TaskId AND ReviewStatus = 'Submitted'
            AND (AssignmentID = @AssignmentId OR AssignmentID IS NULL)
          ORDER BY CASE WHEN AssignmentID = @AssignmentId THEN 0 ELSE 1 END ASC, ReviewID ASC
        )
      `);

      let updatedReviewId = updateRevRes.recordset && updateRevRes.recordset.length > 0 ? updateRevRes.recordset[0].ReviewID : null;

      if (!updatedReviewId) {
        const fallbackRevReq = new sql.Request(transaction);
        fallbackRevReq.input('TaskId', sql.BigInt, taskId);
        fallbackRevReq.input('AssignmentId', sql.BigInt, assignmentId);
        fallbackRevReq.input('ReviewerId', sql.BigInt, authUserId);
        fallbackRevReq.input('RevStage', sql.VarChar(30), kbSource);
        fallbackRevReq.input('KbWf', sql.VarChar(40), kbWf);
        fallbackRevReq.input('Remarks', sql.VarChar(500), reviewerRemarks || reason);
        const fallbackRevRes = await fallbackRevReq.query(`
          INSERT INTO TaskReview (TaskID, AssignmentID, ReviewerID, ReviewDate, ReviewStatus, ReviewStage, NewWorkflowStatus, Remarks)
          OUTPUT INSERTED.ReviewID
          VALUES (@TaskId, @AssignmentId, @ReviewerId, GETDATE(), 'Rework', @RevStage, @KbWf, @Remarks)
        `);
        updatedReviewId = fallbackRevRes.recordset?.[0]?.ReviewID || null;
      }

      // 4. Calculate rework round & worked minutes for this specific user
      const roundReq = new sql.Request(transaction);
      roundReq.input('TaskId', sql.BigInt, taskId);
      const roundRes = await roundReq.query(`
        SELECT ISNULL(MAX(ReworkRound), 0) + 1 AS NextRound FROM TaskRework WHERE TaskID = @TaskId
      `);
      const nextRound = roundRes.recordset[0].NextRound;

      const minsReq = new sql.Request(transaction);
      minsReq.input('TaskId', sql.BigInt, taskId);
      minsReq.input('UserId', sql.BigInt, assignment.UserID);
      const minsRes = await minsReq.query(`
        SELECT CAST(ISNULL(SUM(
          CASE
            WHEN EndTime IS NOT NULL THEN HoursWorked * 60.0
            ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 60.0
          END
        ), 0) AS INT) AS TotalWorkedMinutes
        FROM TimeLog
        WHERE TaskID = @TaskId AND UserID = @UserId
      `);
      const totalWorkedMinutes = minsRes.recordset[0].TotalWorkedMinutes;

      // 5. Insert TaskRework record with exact AssignmentID + ShotID + KBSource attribution
      const insertRewReq = new sql.Request(transaction);
      insertRewReq.input('TaskId', sql.BigInt, taskId);
      insertRewReq.input('AssignmentId', sql.BigInt, assignmentId);
      insertRewReq.input('KBSource', sql.VarChar(30), kbSource);
      insertRewReq.input('KbWf', sql.VarChar(40), kbWf);
      insertRewReq.input('RequestedBy', sql.BigInt, authUserId);
      insertRewReq.input('Reason', sql.VarChar(500), reason.trim());
      insertRewReq.input('ReviewId', sql.BigInt, updatedReviewId);
      insertRewReq.input('AssignedToUserID', sql.BigInt, assignment.UserID);
      insertRewReq.input('AssignedByUserID', sql.BigInt, assignment.AssignedBy || authUserId);
      insertRewReq.input('ReworkRound', sql.Int, nextRound);
      insertRewReq.input('PreviousWorkedMinutes', sql.Int, totalWorkedMinutes);
      insertRewReq.input('AdditionalWorkedMinutes', sql.Int, 0);
      insertRewReq.input('TotalWorkedMinutes', sql.Int, totalWorkedMinutes);
      insertRewReq.input('ReviewerRemarks', sql.NVarChar(1000), reviewerRemarks ? reviewerRemarks.trim() : null);
      insertRewReq.input('CreatedBy', sql.BigInt, authUserId);

      const rewRes = await insertRewReq.query(`
        INSERT INTO TaskRework (
          TaskID, AssignmentID, ShotID, KBSource, PreviousStatus, NewStatus,
          RequestedBy, RequestedDate, Reason, StatusID, ReviewID,
          AssignedToUserID, AssignedByUserID, ReworkRound,
          PreviousWorkedMinutes, AdditionalWorkedMinutes, TotalWorkedMinutes,
          ReviewerRemarks, ReworkStartTime, ReworkEndTime, IsCompleted,
          CreatedBy, CreatedDate, IsDeleted
        )
        OUTPUT INSERTED.ReworkID
        VALUES (
          @TaskId, @AssignmentId, (SELECT ShotID FROM TaskMaster WHERE TaskID=@TaskId), @KBSource, 'LEAD_REVIEW', @KbWf,
          @RequestedBy, GETDATE(), @Reason, 5, @ReviewId,
          @AssignedToUserID, @AssignedByUserID, @ReworkRound,
          @PreviousWorkedMinutes, @AdditionalWorkedMinutes, @TotalWorkedMinutes,
          @ReviewerRemarks, NULL, NULL, 0,
          @CreatedBy, GETDATE(), 0
        )
      `);

      // 6. Synchronize TaskMaster StatusID (resolves to 5 Rework)
      await syncTaskMasterStatusInTx(transaction, taskId, authUserId);

      // 7. Log History & Notify
      await logTaskHistory(transaction, taskId, assignment.TaskStatusID, 5, authUserId, reason.trim());
      if (assignment.UserID) {
        await createNotification(transaction, assignment.UserID, 'REWORK_REQUESTED', 'Rework Requested', `Rework requested for your assignment.`, taskId);
      }

      await transaction.commit();

      const newRework = rewRes.recordset[0];

      return res.status(200).json({
        success: true,
        message: `Rework requested successfully (Round ${nextRound}). Assignment is now in Rework status.`,
        reworkId: newRework.ReworkID,
        reviewId: assignmentId,
        taskId,
        reworkRound: nextRound,
        statusId: 5
      });
    } catch (txErr) {
      await transaction.rollback();
      throw txErr;
    }
  } catch (err) {
    console.error('[requestRework] Error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Failed to request rework.', details: err.message });
  }
}

async function postWorkflowTransition(req, res) {
  try {
    const result = await unifiedReviewWorkflowService.performWorkflowTransition(req.body || {}, req.user);
    return res.status(200).json(result);
  } catch (err) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({ error: err.code || 'WORKFLOW_ERROR', message: err.message });
    }
    console.error('[postWorkflowTransition] Error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Workflow transition failed.', details: err.message });
  }
}

async function getInlineClients(req, res) {
  try {
    const data = await clientWorkflowService.listClients({ status: 'active' });
    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Failed to load clients' });
  }
}

async function postInlineClient(req, res) {
  try {
    const data = await clientWorkflowService.createClient(req.body || {}, parseInt(req.user.userId, 10));
    return res.status(201).json(data);
  } catch (err) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return res.status(500).json({ success: false, message: err.message || 'Failed to create client' });
  }
}

// Router routes under /api/reviews
router.get('/queue', securedAny(getReviewQueue));
router.post('/workflow/transition', securedAny(postWorkflowTransition));
router.get('/clients', authMiddleware(['Super Admin', 'Production Head', 'Project Manager'], getInlineClients));
router.post('/clients', authMiddleware(['Super Admin', 'Production Head', 'Project Manager'], postInlineClient));
router.post('/:reviewId/approve', securedReviewer(approveReview));
router.post('/:reviewId/rework', securedReviewer(requestRework));

module.exports = router;
module.exports.submitTaskForReview = submitTaskForReview;
module.exports.getTaskReviews = getTaskReviews;
module.exports.getReviewQueue = getReviewQueue;
module.exports.approveReview = approveReview;
module.exports.requestRework = requestRework;
module.exports.getLeadDepartment = getLeadDepartment;
module.exports.securedAny = securedAny;
