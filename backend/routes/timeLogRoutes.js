const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/authMiddleware');
const { sql, config } = require('../config/db');
const { checkAndFlagAttendanceConflictInTx } = require('../services/leaveHolidayService');
const { closeActiveWorkStatusInTx } = require('../services/workStatusService');
const { syncTaskMasterStatusInTx, effectiveTaskStatusIdSql, TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL } = require('../utils/taskStatusHelper');
const {
  enforceDailyWorkLimitInTx,
  checkAndEnforceDailyWorkLimit,
  getWorkdayBounds,
} = require('../services/dailyWorkLimitService');

const EFF_TASK_STATUS_SQL = effectiveTaskStatusIdSql('t', 'ta_agg');

function secured(handler) {
  return authMiddleware(['Super Admin', 'Admin', 'Production Head', 'Project Manager', 'Department Supervisor', 'Team Lead', 'Lead', 'Artist', 'QC Artist'], handler);
}

function newRequest(executor) {
  return executor instanceof sql.Transaction ? new sql.Request(executor) : executor.request();
}

/**
 * Serializes Start / Resume / Pause / Stop operations per Artist using SQL Server sp_getapplock
 * so two simultaneous start requests for the same artist can never create duplicate active tasks,
 * while other artists proceed concurrently without blocking.
 */
async function acquireArtistTimeLogLock(transaction, userId) {
  const lockReq = new sql.Request(transaction);
  lockReq.input('Resource', sql.NVarChar(100), `TIMELOG_USER_${userId}`);
  const lockRes = await lockReq.query(`
    DECLARE @LockResult INT;
    EXEC @LockResult = sp_getapplock
      @Resource = @Resource,
      @LockMode = 'Exclusive',
      @LockOwner = 'Transaction',
      @LockTimeout = 5000;
    SELECT @LockResult AS lockResult;
  `);
  const code = lockRes.recordset?.[0]?.lockResult;
  if (code === undefined || code === null || code < 0) {
    const err = new Error('Could not acquire artist timer lock due to concurrent request. Please retry.');
    err.statusCode = 409;
    err.errorCode = 'CONCURRENT_TIMER_LOCK';
    throw err;
  }
}

/**
 * Task Ownership & State Validator (Used for Starting Work Sessions and Manual Time Logging)
 */
async function validateTaskOwnership(executor, taskId, authUserId) {
  const request = newRequest(executor);
  request.input('TaskId', sql.BigInt, taskId);
  request.input('AuthUserId', sql.BigInt, authUserId);

  const taskQuery = await request.query(`
    SELECT
      t.TaskID,
      t.TaskCode,
      t.TaskName,
      t.WorkflowStatus AS TaskWorkflowStatus,
      ${EFF_TASK_STATUS_SQL} AS EffectiveStatusID,
      ISNULL(st.StatusName, 'Unassigned') AS StatusName,
      ua.AssignmentID AS UserAssignmentID,
      ua.StatusID AS UserAssignmentStatusID,
      ua.WorkflowStatus AS UserWorkflowStatus
    FROM TaskMaster t
    LEFT JOIN (
      SELECT TaskID, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
      FROM TaskAssignment
      GROUP BY TaskID
    ) ta_agg ON t.TaskID = ta_agg.TaskID
    LEFT JOIN StatusMaster st ON (${EFF_TASK_STATUS_SQL}) = st.StatusId
    OUTER APPLY (
      SELECT TOP 1 ta.AssignmentID, ta.StatusID, ta.WorkflowStatus
      FROM TaskAssignment ta
      WHERE ta.TaskID = t.TaskID AND ta.UserID = @AuthUserId
      ORDER BY ta.AssignmentID DESC
    ) ua
    WHERE t.TaskID = @TaskId AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
  `);

  if (!taskQuery.recordset || taskQuery.recordset.length === 0) {
    return { valid: false, httpCode: 404, error: 'TASK_NOT_FOUND', message: `Task ${taskId} not found or inactive.` };
  }

  const task = taskQuery.recordset[0];
  if (!task.UserAssignmentID) {
    return { valid: false, httpCode: 403, error: 'NOT_TASK_OWNER', message: 'You are not assigned to work on this task.' };
  }

  const effectiveStatusIdNum = parseInt(task.EffectiveStatusID, 10);
  const assignStatusIdNum = parseInt(task.UserAssignmentStatusID, 10);
  const userWf = String(task.UserWorkflowStatus || task.TaskWorkflowStatus || '').trim().toUpperCase();

  if (['HOLD', 'INTERNAL_HOLD', 'OMIT'].includes(userWf)) {
    return { valid: false, httpCode: 409, error: 'WORKFLOW_BLOCKED', message: `Cannot start timer while task is in ${userWf} status.` };
  }

  if (assignStatusIdNum === 4 || effectiveStatusIdNum === 4 || task.StatusName === 'Completed') {
    return { valid: false, httpCode: 400, error: 'TASK_ALREADY_COMPLETED', message: 'Task is already completed.' };
  }

  if (assignStatusIdNum === 3) {
    return { valid: false, httpCode: 400, error: 'INVALID_STATUS_TRANSITION', message: 'Task is currently under review.' };
  }

  return { valid: true, task };
}

/**
 * Stop Timer Validator:
 * - Allowed even when Task is in Review (3) or Completed (4)
 * - Validates Task exists and is active
 * - Verifies user is assigned OR has an active running TimeLog for this task
 * - Verifies the authenticated user owns the active TimeLog
 */
async function validateStopTimerEligibility(pool, taskId, authUserId, parsedTimeLogId = null) {
  const request = pool.request();
  request.input('TaskId', sql.BigInt, taskId);
  request.input('AuthUserId', sql.BigInt, authUserId);
  if (parsedTimeLogId) {
    request.input('TimeLogId', sql.BigInt, parsedTimeLogId);
  }

  const queryStr = `
    SELECT
      t.TaskID,
      t.TaskCode,
      t.TaskName,
      t.StatusID,
      ISNULL(st.StatusName, 'Unassigned') AS StatusName,
      (SELECT CASE WHEN EXISTS (
         SELECT 1 FROM TaskAssignment ta WHERE ta.TaskID = t.TaskID AND ta.UserID = @AuthUserId
      ) THEN 1 ELSE 0 END) AS IsAssignedToUser,
      (SELECT CASE WHEN EXISTS (
         SELECT 1 FROM TimeLog tl 
         WHERE tl.TaskID = t.TaskID 
           AND tl.UserID = @AuthUserId 
           AND tl.EndTime IS NULL
           ${parsedTimeLogId ? 'AND tl.TimeLogID = @TimeLogId' : ''}
      ) THEN 1 ELSE 0 END) AS HasActiveTimeLog
    FROM TaskMaster t
    LEFT JOIN StatusMaster st ON t.StatusID = st.StatusId
    WHERE t.TaskID = @TaskId AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
  `;

  const taskQuery = await request.query(queryStr);

  if (!taskQuery.recordset || taskQuery.recordset.length === 0) {
    return { valid: false, httpCode: 404, error: 'TASK_NOT_FOUND', message: `Task ${taskId} not found or inactive.` };
  }

  const task = taskQuery.recordset[0];

  // Must either be currently assigned or have an open active TimeLog
  if (task.IsAssignedToUser !== 1 && task.HasActiveTimeLog !== 1) {
    return { valid: false, httpCode: 403, error: 'NOT_TASK_OWNER', message: 'You are not assigned to work on this task and do not own any active session.' };
  }

  return { valid: true, task, hasActiveTimeLog: task.HasActiveTimeLog === 1 };
}

// 1. POST /api/time-logs/start (and /resume) - Start an open work session
async function startTimerSession(req, res) {
  try {
    const { taskId } = req.body || {};
    const parsedTaskId = parseInt(taskId, 10);
    const authUserId = parseInt(req.user?.userId, 10);

    if (isNaN(parsedTaskId) || parsedTaskId <= 0) {
      return res.status(400).json({ error: 'INVALID_TASK_ID', message: 'taskId must be a valid positive number' });
    }
    if (isNaN(authUserId) || authUserId <= 0) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid authenticated user token' });
    }

    const pool = await sql.connect(config);

    // Concurrency check using per-artist sp_getapplock + UPDLOCK/HOLDLOCK transaction
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
      await acquireArtistTimeLogLock(transaction, authUserId);

      const check = await validateTaskOwnership(transaction, parsedTaskId, authUserId);
      if (!check.valid) {
        await transaction.rollback();
        return res.status(check.httpCode).json({ error: check.error, message: check.message });
      }

      // Enforce 9-hour daily working limit atomically (auto-pauses any active timer if >= 9h)
      const dailyStatus = await enforceDailyWorkLimitInTx(transaction, authUserId);
      if (dailyStatus.limitReached) {
        await transaction.rollback();
        return res.status(409).json({
          error: 'DAILY_LIMIT_REACHED',
          message: `Daily ${dailyStatus.limitDisplay} working limit reached (${dailyStatus.usedDisplay} / ${dailyStatus.limitDisplay}). Next working session resets ${dailyStatus.nextResetDisplay}.`,
          dailyLimit: dailyStatus
        });
      }

      const checkReq = new sql.Request(transaction);
      checkReq.input('UserId', sql.BigInt, authUserId);

      const existingOpen = await checkReq.query(`
        SELECT TOP 1
          tl.TimeLogID,
          tl.TaskID,
          tl.StartTime,
          t.TaskCode,
          t.TaskName,
          s.ShotCode
        FROM TimeLog tl WITH (UPDLOCK, HOLDLOCK)
        INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
        LEFT JOIN ShotMaster s ON t.ShotID = s.ShotId
        WHERE tl.UserID = @UserId
          AND tl.EndTime IS NULL
          AND t.IsActive = 1
          AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
        ORDER BY tl.StartTime DESC, tl.TimeLogID DESC
      `);

      if (existingOpen.recordset && existingOpen.recordset.length > 0) {
        const active = existingOpen.recordset[0];
        await transaction.rollback();

        if (Number(active.TaskID) === parsedTaskId) {
          return res.status(409).json({
            error: 'TIMELOG_ALREADY_RUNNING',
            message: 'A work session is already active for this task.',
            activeSession: {
              timeLogId: active.TimeLogID,
              taskId: Number(active.TaskID),
              taskCode: active.TaskCode,
              startTime: active.StartTime
            }
          });
        }

        return res.status(409).json({
          error: 'ANOTHER_TASK_ACTIVE',
          message: `You already have an active task (${active.TaskCode}). Pause or submit it before starting another task.`,
          activeTask: {
            timeLogId: active.TimeLogID,
            taskId: Number(active.TaskID),
            taskCode: active.TaskCode,
            taskName: active.TaskName,
            shotCode: active.ShotCode,
            startTime: active.StartTime
          }
        });
      }

      // If the artist was in manual Break or Idle status, automatically resume Working status when starting a task timer
      const closedWorkStatus = await closeActiveWorkStatusInTx(transaction, authUserId, 'TASK_STARTED');

      const insertReq = new sql.Request(transaction);
      insertReq.input('TaskId', sql.BigInt, parsedTaskId);
      insertReq.input('UserId', sql.BigInt, authUserId);
      insertReq.input('WorkDate', sql.Date, dailyStatus.workDate);
      insertReq.input('Remarks', sql.VarChar(500), 'Timer Session');

      const insertRes = await insertReq.query(`
        INSERT INTO TimeLog (TaskID, UserID, WorkDate, StartTime, EndTime, HoursWorked, Remarks, CreatedDate)
        OUTPUT INSERTED.TimeLogID, INSERTED.StartTime, INSERTED.WorkDate
        VALUES (@TaskId, @UserId, @WorkDate, GETDATE(), NULL, 0.00, @Remarks, GETDATE())
      `);

      // Update specific user assignment status to 2 (In Progress) & WorkflowStatus = IN_PROGRESS if currently 1 (Assigned) or 5 (Rework)
      const updateAssignmentReq = new sql.Request(transaction);
      updateAssignmentReq.input('TaskId', sql.BigInt, parsedTaskId);
      updateAssignmentReq.input('UserId', sql.BigInt, authUserId);
      await updateAssignmentReq.query(`
        UPDATE TaskAssignment
        SET StatusID = 2,
            WorkflowStatus = 'IN_PROGRESS',
            WorkflowUpdatedBy = @UserId,
            WorkflowUpdatedAt = GETDATE()
        WHERE AssignmentID = (
          SELECT TOP 1 AssignmentID
          FROM TaskAssignment
          WHERE TaskID = @TaskId AND UserID = @UserId
          ORDER BY AssignmentID DESC
        )
        AND StatusID IN (1, 5);
      `);

      // Record ReworkStartTime on active rework round when artist begins rework
      const updateReworkReq = new sql.Request(transaction);
      updateReworkReq.input('TaskId', sql.BigInt, parsedTaskId);
      updateReworkReq.input('UserId', sql.BigInt, authUserId);
      await updateReworkReq.query(`
        UPDATE TaskRework
        SET ReworkStartTime = ISNULL(ReworkStartTime, GETDATE())
        WHERE TaskID = @TaskId
          AND AssignedToUserID = @UserId
          AND ISNULL(IsCompleted, 0) = 0
          AND ISNULL(IsDeleted, 0) = 0;
      `);

      // Sync TaskMaster.StatusID with authoritative assignment rule (preserves 5 if another artist is still in Rework)
      await syncTaskMasterStatusInTx(transaction, parsedTaskId, authUserId);

      await transaction.commit();

      const newLog = insertRes.recordset[0];
      try {
        await checkAndFlagAttendanceConflictInTx(transaction, {
          userId: authUserId,
          workDateYmd: dailyStatus.workDate,
          activitySource: 'TIMELOG',
          activityReferenceId: newLog.TimeLogID,
          hoursWorked: 0
        });
      } catch (conflictErr) {
        console.warn('[timeLogRoutes] Non-fatal leave conflict flag (timer start):', conflictErr?.message);
      }
      return res.status(201).json({
        success: true,
        message: 'Work session started successfully',
        timeLog: {
          timeLogId: newLog.TimeLogID,
          taskId: parsedTaskId,
          userId: authUserId,
          workDate: newLog.WorkDate,
          startTime: newLog.StartTime,
          endTime: null,
          hoursWorked: 0
        },
        closedWorkStatus,
        dailyLimit: dailyStatus
      });
    } catch (txErr) {
      try { await transaction.rollback(); } catch (_) {}
      if (txErr?.statusCode === 409) {
        return res.status(409).json({ error: txErr.errorCode || 'CONFLICT', message: txErr.message });
      }
      throw txErr;
    }
  } catch (err) {
    console.error('[startTimerSession] Error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Failed to start work session', error: err.message });
  }
}

// 2. POST /api/time-logs/stop (and /pause) - Stop/pause an active work session
async function stopTimerSession(req, res) {
  try {
    const { taskId, timeLogId } = req.body || {};
    const parsedTaskId = parseInt(taskId, 10);
    const authUserId = parseInt(req.user?.userId, 10);
    const parsedTimeLogId = timeLogId ? parseInt(timeLogId, 10) : null;

    if (isNaN(parsedTaskId) || parsedTaskId <= 0) {
      return res.status(400).json({ error: 'INVALID_TASK_ID', message: 'taskId must be a valid positive number' });
    }
    if (isNaN(authUserId) || authUserId <= 0) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid authenticated user token' });
    }
    if (parsedTimeLogId !== null && (isNaN(parsedTimeLogId) || parsedTimeLogId <= 0)) {
      return res.status(400).json({ error: 'INVALID_TIMELOG_ID', message: 'timeLogId must be a valid positive number' });
    }

    const pool = await sql.connect(config);
    const check = await validateStopTimerEligibility(pool, parsedTaskId, authUserId, parsedTimeLogId);
    if (!check.valid) {
      return res.status(check.httpCode).json({ error: check.error, message: check.message });
    }

    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
      await acquireArtistTimeLogLock(transaction, authUserId);

      const openReq = new sql.Request(transaction);
      openReq.input('TaskId', sql.BigInt, parsedTaskId);
      openReq.input('UserId', sql.BigInt, authUserId);
      if (parsedTimeLogId) {
        openReq.input('TimeLogId', sql.BigInt, parsedTimeLogId);
      }

      const openResult = await openReq.query(`
        SELECT TOP 1 TimeLogID, TaskID, UserID, StartTime, EndTime, HoursWorked
        FROM TimeLog WITH (UPDLOCK, HOLDLOCK)
        WHERE TaskID = @TaskId 
          AND UserID = @UserId 
          AND EndTime IS NULL
          ${parsedTimeLogId ? 'AND TimeLogID = @TimeLogId' : ''}
        ORDER BY TimeLogID DESC
      `);

      if (!openResult.recordset || openResult.recordset.length === 0) {
        // Concurrency safeguard: check if this session was already stopped by a duplicate/concurrent request
        const checkClosedReq = new sql.Request(transaction);
        checkClosedReq.input('TaskId', sql.BigInt, parsedTaskId);
        checkClosedReq.input('UserId', sql.BigInt, authUserId);
        if (parsedTimeLogId) {
          checkClosedReq.input('TimeLogId', sql.BigInt, parsedTimeLogId);
        }

        const closedResult = await checkClosedReq.query(`
          SELECT TOP 1 TimeLogID, StartTime, EndTime, HoursWorked
          FROM TimeLog WITH (UPDLOCK, HOLDLOCK)
          WHERE TaskID = @TaskId 
            AND UserID = @UserId
            ${parsedTimeLogId ? 'AND TimeLogID = @TimeLogId' : ''}
          ORDER BY TimeLogID DESC
        `);

        await transaction.rollback();

        if (closedResult.recordset && closedResult.recordset.length > 0 && closedResult.recordset[0].EndTime !== null) {
          return res.status(409).json({
            error: 'SESSION_ALREADY_STOPPED',
            message: 'This work session has already been stopped.',
            timeLog: {
              timeLogId: closedResult.recordset[0].TimeLogID,
              taskId: parsedTaskId,
              userId: authUserId,
              startTime: closedResult.recordset[0].StartTime,
              endTime: closedResult.recordset[0].EndTime,
              hoursWorked: parseFloat(closedResult.recordset[0].HoursWorked)
            }
          });
        }

        return res.status(409).json({
          error: 'NO_ACTIVE_TIMELOG',
          message: 'No active work session exists for this task.'
        });
      }

      const activeLog = openResult.recordset[0];
      const targetTimeLogId = activeLog.TimeLogID;

      const updateReq = new sql.Request(transaction);
      updateReq.input('TimeLogId', sql.BigInt, targetTimeLogId);
      updateReq.input('TaskId', sql.BigInt, parsedTaskId);
      updateReq.input('UserId', sql.BigInt, authUserId);

      const updateRes = await updateReq.query(`
        DECLARE @Now DATETIME2 = GETDATE();
        DECLARE @Start DATETIME2;
        SELECT @Start = StartTime FROM TimeLog WHERE TimeLogID = @TimeLogId;

        DECLARE @Seconds INT = DATEDIFF(SECOND, @Start, @Now);
        DECLARE @Hours DECIMAL(10,2) = CASE
          WHEN @Seconds <= 0 THEN 0.00
          WHEN CAST(@Seconds AS DECIMAL(10,2)) / 3600.00 < 0.01 THEN 0.01
          ELSE ROUND(CAST(@Seconds AS DECIMAL(10,2)) / 3600.00, 2)
        END;

        UPDATE TimeLog
        SET EndTime = @Now,
            HoursWorked = @Hours
        OUTPUT INSERTED.TimeLogID, INSERTED.TaskID, INSERTED.UserID, INSERTED.StartTime, INSERTED.EndTime, INSERTED.HoursWorked
        WHERE TimeLogID = @TimeLogId AND TaskID = @TaskId AND UserID = @UserId AND EndTime IS NULL;
      `);

      if (!updateRes.recordset || updateRes.recordset.length === 0) {
        await transaction.rollback();
        return res.status(409).json({
          error: 'SESSION_ALREADY_STOPPED',
          message: 'Work session was already stopped by another request.'
        });
      }

      const dailyLimitAfterStop = await enforceDailyWorkLimitInTx(transaction, authUserId);
      await transaction.commit();

      const closed = updateRes.recordset[0];
      return res.status(200).json({
        success: true,
        message: 'Work session paused successfully',
        isPaused: true,
        timeLog: {
          timeLogId: closed.TimeLogID,
          taskId: closed.TaskID,
          userId: closed.UserID,
          startTime: closed.StartTime,
          endTime: closed.EndTime,
          hoursWorked: parseFloat(closed.HoursWorked)
        },
        dailyLimit: dailyLimitAfterStop
      });
    } catch (txErr) {
      await transaction.rollback();
      throw txErr;
    }
  } catch (err) {
    console.error('[stopTimerSession] Error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Failed to stop work session', error: err.message });
  }
}

// 3. POST /api/time-logs - Manual work logging (Secured & Validated)
async function createTimeLog(req, res) {
  try {
    const { taskId, workDate, hoursWorked, remarks } = req.body || {};

    const parsedTaskId = parseInt(taskId, 10);
    const authUserId = parseInt(req.user?.userId, 10);
    const parsedHours = parseFloat(hoursWorked) || 0;

    if (isNaN(parsedTaskId) || parsedTaskId <= 0) {
      return res.status(400).json({ error: 'INVALID_TASK_ID', message: 'taskId must be a valid positive number' });
    }

    if (isNaN(authUserId) || authUserId <= 0) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid authenticated user token' });
    }

    if (parsedHours <= 0) {
      return res.status(400).json({ error: 'INVALID_HOURS', message: 'hoursWorked must be greater than 0' });
    }

    const pool = await sql.connect(config);
    const check = await validateTaskOwnership(pool, parsedTaskId, authUserId);
    if (!check.valid) {
      return res.status(check.httpCode).json({ error: check.error, message: check.message });
    }

    const bounds = getWorkdayBounds();
    const logWorkDate = workDate ? new Date(workDate) : new Date(`${bounds.workDateYmd}T00:00:00Z`);
    const targetYmd = workDate ? String(workDate).slice(0, 10) : bounds.workDateYmd;

    if (targetYmd === bounds.workDateYmd) {
      const dailyStatus = await checkAndEnforceDailyWorkLimit(authUserId, pool);
      if (dailyStatus.roleEnforced && (dailyStatus.limitReached || (dailyStatus.usedSeconds + Math.round(parsedHours * 3600)) > (dailyStatus.limitSeconds + 60))) {
        return res.status(409).json({
          error: 'DAILY_LIMIT_REACHED',
          message: `Daily ${dailyStatus.limitDisplay} working limit would be exceeded (${dailyStatus.usedDisplay} used, ${dailyStatus.remainingDisplay} remaining).`,
          dailyLimit: dailyStatus
        });
      }
    }

    const insertReq = pool.request();
    insertReq.input('TaskID', sql.BigInt, parsedTaskId);
    insertReq.input('UserID', sql.BigInt, authUserId);
    insertReq.input('WorkDate', sql.Date, logWorkDate);
    insertReq.input('HoursWorked', sql.Decimal(10, 2), parsedHours);
    insertReq.input('Remarks', sql.VarChar(500), remarks || 'Manual Entry');

    const insertRes = await insertReq.query(`
      INSERT INTO TimeLog (TaskID, UserID, WorkDate, StartTime, EndTime, HoursWorked, Remarks, CreatedDate)
      OUTPUT INSERTED.TimeLogID, INSERTED.CreatedDate
      VALUES (@TaskID, @UserID, @WorkDate, GETDATE(), GETDATE(), @HoursWorked, @Remarks, GETDATE())
    `);

    const newLog = insertRes.recordset[0];
    try {
      await checkAndFlagAttendanceConflictInTx(pool, {
        userId: authUserId,
        workDateYmd: targetYmd,
        activitySource: 'TIMELOG',
        activityReferenceId: newLog.TimeLogID,
        hoursWorked: parsedHours
      });
    } catch (conflictErr) {
      console.warn('[timeLogRoutes] Non-fatal leave conflict flag (manual log):', conflictErr?.message);
    }

    return res.status(201).json({
      success: true,
      message: 'Time log recorded successfully',
      timeLog: {
        timeLogId: newLog.TimeLogID,
        taskId: parsedTaskId,
        userId: authUserId,
        workDate: logWorkDate.toISOString().slice(0, 10),
        hoursWorked: parsedHours,
        remarks: remarks || 'Manual Entry',
        createdDate: newLog.CreatedDate
      }
    });

  } catch (err) {
    console.error('[createTimeLog] Error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Failed to record time log', error: err.message });
  }
}

// 4. GET /api/time-logs/task/:taskId - Fetch historical sessions for a task
async function getTimeLogsByTask(req, res) {
  try {
    const { taskId } = req.params;
    const parsedTaskId = parseInt(taskId, 10);

    if (isNaN(parsedTaskId)) {
      return res.status(400).json({ error: 'INVALID_TASK_ID', message: 'Invalid taskId' });
    }

    const pool = await sql.connect(config);
    const request = pool.request();
    request.input('TaskId', sql.BigInt, parsedTaskId);

    const result = await request.query(`
      SELECT
        tl.TimeLogID AS timeLogId,
        tl.TimeLogID AS id,
        tl.TaskID AS taskId,
        tl.UserID AS userId,
        u.FullName AS userName,
        u.FullName AS artistName,
        tl.WorkDate AS workDate,
        tl.StartTime AS startTime,
        tl.EndTime AS endTime,
        tl.HoursWorked AS hoursWorked,
        (ISNULL(tl.HoursWorked, 0) * 60) AS totalMinutes,
        tl.Remarks AS remarks,
        tl.CreatedDate AS createdDate
      FROM TimeLog tl
      LEFT JOIN UserMaster u ON tl.UserID = u.UserId
      WHERE tl.TaskID = @TaskId
      ORDER BY tl.CreatedDate DESC, tl.TimeLogID DESC
    `);

    return res.json({ success: true, items: result.recordset || [] });
  } catch (err) {
    console.error('[getTimeLogsByTask] Error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Failed to fetch time logs', error: err.message });
  }
}

// 5. GET /api/time-logs/task/:taskId/summary - Fetch task time summary & active session
async function getTimeLogSummary(req, res) {
  try {
    const { taskId } = req.params;
    const { userId } = req.query;
    const parsedTaskId = parseInt(taskId, 10);
    const parsedUserId = parseInt(userId, 10);

    if (isNaN(parsedTaskId)) {
      return res.status(400).json({ error: 'INVALID_TASK_ID', message: 'Invalid taskId' });
    }

    const pool = await sql.connect(config);
    const request = pool.request();
    request.input('TaskId', sql.BigInt, parsedTaskId);
    if (!isNaN(parsedUserId)) {
      request.input('UserId', sql.BigInt, parsedUserId);
    }

    const taskQueryStr = !isNaN(parsedUserId) ? `
      SELECT
        t.TaskID AS taskId,
        t.EstimatedHours AS estimatedHours,
        (t.EstimatedHours / 8.0) AS estimatedBid,
        ta.TargetHours AS targetHours,
        (ta.TargetHours / 8.0) AS targetBid,
        ta.UserID AS assignedArtistId
      FROM TaskMaster t
      LEFT JOIN TaskAssignment ta ON t.TaskID = ta.TaskID AND ta.UserID = @UserId
      WHERE t.TaskID = @TaskId AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
    ` : `
      SELECT
        t.TaskID AS taskId,
        t.EstimatedHours AS estimatedHours,
        (t.EstimatedHours / 8.0) AS estimatedBid,
        (SELECT SUM(TargetHours) FROM TaskAssignment WHERE TaskID = t.TaskID) AS targetHours,
        ((SELECT SUM(TargetHours) FROM TaskAssignment WHERE TaskID = t.TaskID) / 8.0) AS targetBid,
        NULL AS assignedArtistId
      FROM TaskMaster t
      WHERE t.TaskID = @TaskId AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
    `;

    const taskQuery = await request.query(taskQueryStr);

    if (!taskQuery.recordset || taskQuery.recordset.length === 0) {
      return res.status(404).json({ error: 'TASK_NOT_FOUND', message: `Task ${parsedTaskId} not found or inactive.` });
    }

    const task = taskQuery.recordset[0];

    const logsReq = pool.request();
    logsReq.input('TaskId', sql.BigInt, parsedTaskId);
    if (!isNaN(parsedUserId)) {
      logsReq.input('UserId', sql.BigInt, parsedUserId);
    }

    const logsRes = await logsReq.query(`
      SELECT
        TimeLogID AS timeLogId,
        UserID AS userId,
        StartTime AS startTime,
        EndTime AS endTime,
        HoursWorked AS hoursWorked,
        CASE
          WHEN EndTime IS NULL THEN DATEDIFF(SECOND, StartTime, GETDATE())
          ELSE NULL
        END AS currentElapsedSeconds
      FROM TimeLog
      WHERE TaskID = @TaskId ${!isNaN(parsedUserId) ? 'AND UserID = @UserId' : ''}
    `);

    const sessions = logsRes.recordset || [];
    let closedHoursSum = 0;
    let activeSession = null;

    for (const session of sessions) {
      if (session.endTime === null) {
        activeSession = {
          timeLogId: session.timeLogId,
          userId: session.userId,
          startTime: session.startTime,
          elapsedSeconds: Math.max(0, session.currentElapsedSeconds || 0)
        };
      } else {
        closedHoursSum += parseFloat(session.hoursWorked) || 0;
      }
    }

    let activeHours = 0;
    if (activeSession) {
      activeHours = activeSession.elapsedSeconds / 3600.0;
    }

    const actualWorkedHours = Math.round((closedHoursSum + activeHours) * 100) / 100;
    const actualWorkedMinutes = Math.round(actualWorkedHours * 60);

    const isArtistOrQC = req.user?.roleName === 'Artist' || req.user?.roleName === 'QC Artist';
    const baseAllocationHours = isArtistOrQC
      ? (task.targetHours || 0)
      : (task.targetHours ?? task.estimatedHours ?? 0);
    const remainingHours = Math.round((baseAllocationHours - actualWorkedHours) * 100) / 100;

    return res.json({
      success: true,
      taskId: parsedTaskId,
      estimatedHours: isArtistOrQC ? null : task.estimatedHours,
      estimatedBid: isArtistOrQC ? null : task.estimatedBid,
      targetHours: task.targetHours || 0,
      targetBid: task.targetBid || 0,
      actualWorkedHours,
      actualWorkedMinutes,
      remainingHours,
      sessionCount: sessions.length,
      activeSession
    });

  } catch (err) {
    console.error('[getTimeLogSummary] Error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Failed to fetch time log summary', error: err.message });
  }
}

// 6. GET /api/time-logs/active - Get the authenticated artist's currently active task session
async function getActiveTimerSession(req, res) {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const authUserId = parseInt(req.user?.userId, 10);
    if (isNaN(authUserId) || authUserId <= 0) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid authenticated user token' });
    }

    const pool = await sql.connect(config);
    const dailyLimit = await checkAndEnforceDailyWorkLimit(authUserId, pool);

    const activeRes = await pool.request()
      .input('UserId', sql.BigInt, authUserId)
      .query(`
        SELECT TOP 1
          tl.TimeLogID AS timeLogId,
          tl.TaskID AS taskId,
          t.TaskCode AS taskCode,
          t.TaskName AS taskName,
          s.ShotCode AS shotCode,
          pm.ProjectId AS projectId,
          pm.ProjectName AS projectName,
          tl.StartTime AS startTime,
          CASE WHEN DATEDIFF(SECOND, tl.StartTime, GETDATE()) > 0
               THEN DATEDIFF(SECOND, tl.StartTime, GETDATE()) ELSE 0 END AS elapsedSeconds
        FROM TimeLog tl
        INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
        LEFT JOIN ShotMaster s ON t.ShotID = s.ShotId
        LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
        LEFT JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
        WHERE tl.UserID = @UserId
          AND tl.EndTime IS NULL
          AND t.IsActive = 1
          AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
        ORDER BY tl.StartTime DESC, tl.TimeLogID DESC
      `);

    const row = activeRes.recordset?.[0] || null;
    return res.json({
      success: true,
      activeTask: row ? {
        timeLogId: Number(row.timeLogId),
        taskId: Number(row.taskId),
        taskCode: row.taskCode,
        taskName: row.taskName,
        shotCode: row.shotCode,
        projectId: row.projectId ? Number(row.projectId) : null,
        projectName: row.projectName || null,
        startTime: row.startTime,
        elapsedSeconds: Number(row.elapsedSeconds || 0)
      } : null,
      dailyLimit
    });
  } catch (err) {
    console.error('[getActiveTimerSession] Error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Failed to fetch active work session', error: err.message });
  }
}

// 7. GET /api/time-logs/daily-status & POST /api/time-logs/enforce-daily-limit
async function getDailyWorkStatus(req, res) {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const authUserId = parseInt(req.user?.userId, 10);
    if (isNaN(authUserId) || authUserId <= 0) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid authenticated user token' });
    }
    const pool = await sql.connect(config);
    const dailyLimit = await checkAndEnforceDailyWorkLimit(authUserId, pool);
    return res.json({ success: true, dailyLimit });
  } catch (err) {
    console.error('[getDailyWorkStatus] Error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Failed to fetch daily work limit status', error: err.message });
  }
}

router.get('/daily-status', secured(getDailyWorkStatus));
router.post('/enforce-daily-limit', secured(getDailyWorkStatus));
router.get('/active', secured(getActiveTimerSession));
router.post('/start', secured(startTimerSession));
router.post('/resume', secured(startTimerSession));
router.post('/stop', secured(stopTimerSession));
router.post('/pause', secured(stopTimerSession));
router.post('/', secured(createTimeLog));
router.get('/task/:taskId/summary', secured(getTimeLogSummary));
router.get('/task/:taskId', secured(getTimeLogsByTask));

module.exports = router;
module.exports.acquireArtistTimeLogLock = acquireArtistTimeLogLock;
