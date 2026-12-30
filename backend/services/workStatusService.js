const { sql, config } = require('../config/db');
const { getWorkdayBounds, MAX_CROSS_DAY_WORK_STATUS_SECONDS, acquireArtistDailyLock } = require('./dailyWorkLimitService');
const { checkAndFlagAttendanceConflictInTx } = require('./leaveHolidayService');

const VALID_STATUS_TYPES = ['BREAK', 'IDLE'];
const MAX_PAUSEABLE_TIMER_HOURS = Math.max(1, parseInt(process.env.MAX_PAUSEABLE_TIMER_HOURS || '16', 10) || 16);
const MAX_PAUSEABLE_TIMER_SECONDS = MAX_PAUSEABLE_TIMER_HOURS * 3600;

async function getPool(customPool = null) {
  return customPool || sql.connect(config);
}

/**
 * Checks whether dbo.ArtistWorkStatusLog exists in the connected database.
 * Prevents runtime crashes on live databases before the table migration is applied.
 */
async function hasWorkStatusTable(pool) {
  const res = await pool.request().query(`
    SELECT CASE WHEN OBJECT_ID('dbo.ArtistWorkStatusLog', 'U') IS NOT NULL THEN 1 ELSE 0 END AS existsFlag
  `);
  return Boolean(res.recordset?.[0]?.existsFlag);
}

function formatStatusLabel(statusType) {
  if (statusType === 'BREAK') return 'On Break';
  if (statusType === 'IDLE') return 'Idle';
  return 'Working';
}

/**
 * Atomically closes any active Break/Idle session inside an existing SQL transaction.
 * Reused by resumeWorkStatus, startTimerSession, and logout lifecycle hooks.
 */
async function closeActiveWorkStatusInTx(transaction, userId, closeReason = 'RESUME_WORK') {
  const tableCheck = await new sql.Request(transaction).query(`
    SELECT CASE WHEN OBJECT_ID('dbo.ArtistWorkStatusLog', 'U') IS NOT NULL THEN 1 ELSE 0 END AS existsFlag
  `);
  if (!tableCheck.recordset?.[0]?.existsFlag) {
    return null;
  }

  const lockReq = new sql.Request(transaction);
  lockReq.input('UserId', sql.BigInt, userId);
  const openRes = await lockReq.query(`
    SELECT TOP 1 StatusLogID, StatusType, WorkDate, StartTime, RelatedTaskID, RelatedProjectID
    FROM ArtistWorkStatusLog WITH (UPDLOCK, HOLDLOCK)
    WHERE UserID = @UserId AND EndTime IS NULL
  `);

  if (!openRes.recordset || openRes.recordset.length === 0) {
    return null;
  }

  const openRow = openRes.recordset[0];
  const bounds = getWorkdayBounds();
  const updateReq = new sql.Request(transaction);
  updateReq.input('StatusLogId', sql.BigInt, openRow.StatusLogID);
  updateReq.input('UserId', sql.BigInt, userId);
  updateReq.input('CloseReason', sql.VarChar(30), closeReason);
  updateReq.input('WindowStartStr', sql.VarChar(30), bounds.windowStartSqlIst);
  updateReq.input('NowStr', sql.VarChar(30), bounds.nowSqlIst);
  updateReq.input('MaxCrossDayStatusSec', sql.Int, MAX_CROSS_DAY_WORK_STATUS_SECONDS);

  const closedRes = await updateReq.query(`
    DECLARE @Now DATETIME2 = CONVERT(DATETIME2, @NowStr, 120);
    DECLARE @WindowStart DATETIME2 = CONVERT(DATETIME2, @WindowStartStr, 120);
    DECLARE @CrossDayCutoff DATETIME2 = DATEADD(SECOND, -@MaxCrossDayStatusSec, @WindowStart);
    DECLARE @IsStale BIT = CASE
      WHEN EXISTS (
        SELECT 1 FROM ArtistWorkStatusLog
        WHERE StatusLogID = @StatusLogId AND UserID = @UserId AND EndTime IS NULL
          AND StartTime < @WindowStart
          AND (StartTime < @CrossDayCutoff OR DATEDIFF(SECOND, StartTime, @Now) > @MaxCrossDayStatusSec)
      ) THEN 1 ELSE 0 END;

    UPDATE ArtistWorkStatusLog
    SET EndTime = @Now,
        DurationSeconds = CASE
          WHEN @IsStale = 1 THEN 0
          WHEN DATEDIFF(SECOND, StartTime, @Now) > 0 THEN DATEDIFF(SECOND, StartTime, @Now)
          ELSE 0
        END,
        CloseReason = CASE
          WHEN @IsStale = 1 THEN 'STALE_AUTO_CLOSED'
          ELSE @CloseReason
        END
    OUTPUT INSERTED.StatusLogID, INSERTED.UserID, INSERTED.StatusType, INSERTED.WorkDate,
           INSERTED.StartTime, INSERTED.EndTime, INSERTED.DurationSeconds,
           INSERTED.RelatedTaskID, INSERTED.RelatedProjectID, INSERTED.CloseReason
    WHERE StatusLogID = @StatusLogId AND UserID = @UserId AND EndTime IS NULL;
  `);

  const closed = closedRes.recordset?.[0];
  if (!closed) return null;

  return {
    statusLogId: Number(closed.StatusLogID),
    userId: Number(closed.UserID),
    statusType: closed.StatusType,
    statusLabel: formatStatusLabel(closed.StatusType),
    workDate: closed.WorkDate,
    startTime: closed.StartTime,
    endTime: closed.EndTime,
    durationSeconds: Number(closed.DurationSeconds || 0),
    relatedTaskId: closed.RelatedTaskID ? Number(closed.RelatedTaskID) : null,
    relatedProjectId: closed.RelatedProjectID ? Number(closed.RelatedProjectID) : null,
    closeReason: closed.CloseReason
  };
}

/**
 * Fetches current Break/Idle state, today's Break & Idle totals, and any running task timer for userId.
 */
async function getMyWorkStatus(userId, customPool = null) {
  const pool = await getPool(customPool);
  const parsedUserId = parseInt(userId, 10);

  if (isNaN(parsedUserId) || parsedUserId <= 0) {
    return { ok: false, httpCode: 400, error: 'INVALID_USER', message: 'Invalid authenticated userId.' };
  }

  const timerRes = await pool.request()
    .input('UserId', sql.BigInt, parsedUserId)
    .query(`
      SELECT TOP 1
        tl.TimeLogID AS timeLogId,
        tl.TaskID AS taskId,
        t.TaskCode AS taskCode,
        t.TaskName AS taskName,
        pm.ProjectId AS projectId,
        pm.ProjectCode AS projectCode,
        tl.StartTime AS startTime,
        CASE WHEN DATEDIFF(SECOND, tl.StartTime, GETDATE()) > 0
             THEN DATEDIFF(SECOND, tl.StartTime, GETDATE()) ELSE 0 END AS elapsedSeconds
      FROM TimeLog tl
      INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
      LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
      LEFT JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
      WHERE tl.UserID = @UserId AND tl.EndTime IS NULL
      ORDER BY tl.StartTime DESC, tl.TimeLogID DESC
    `);

  const runningTimer = timerRes.recordset?.[0] || null;
  const activeTaskTimer = runningTimer ? {
    timeLogId: Number(runningTimer.timeLogId),
    taskId: Number(runningTimer.taskId),
    taskCode: runningTimer.taskCode,
    taskName: runningTimer.taskName,
    projectId: runningTimer.projectId ? Number(runningTimer.projectId) : null,
    projectCode: runningTimer.projectCode || null,
    startTime: runningTimer.startTime,
    elapsedSeconds: Number(runningTimer.elapsedSeconds || 0)
  } : null;

  const tableExists = await hasWorkStatusTable(pool);
  if (!tableExists) {
    return {
      ok: true,
      initialized: false,
      currentStatus: 'WORKING',
      statusLabel: 'Working',
      activeSession: null,
      todayBreakSeconds: 0,
      todayIdleSeconds: 0,
      activeTaskTimer
    };
  }

  const bounds = getWorkdayBounds();
  const [activeRes, todayRes] = await Promise.all([
    pool.request()
      .input('UserId', sql.BigInt, parsedUserId)
      .input('WindowStartStr', sql.VarChar(30), bounds.windowStartSqlIst)
      .input('NowStr', sql.VarChar(30), bounds.nowSqlIst)
      .input('MaxCrossDayStatusSec', sql.Int, MAX_CROSS_DAY_WORK_STATUS_SECONDS)
      .query(`
        DECLARE @Now DATETIME2 = CONVERT(DATETIME2, @NowStr, 120);
        DECLARE @WindowStart DATETIME2 = CONVERT(DATETIME2, @WindowStartStr, 120);
        DECLARE @CrossDayCutoff DATETIME2 = DATEADD(SECOND, -@MaxCrossDayStatusSec, @WindowStart);
        SELECT TOP 1
          ws.StatusLogID AS statusLogId,
          ws.StatusType AS statusType,
          ws.WorkDate AS workDate,
          ws.StartTime AS startTime,
          ws.RelatedTaskID AS relatedTaskId,
          ws.RelatedProjectID AS relatedProjectId,
          ws.Notes AS notes,
          t.TaskCode AS relatedTaskCode,
          pm.ProjectName AS relatedProjectName,
          CASE WHEN DATEDIFF(SECOND, ws.StartTime, @Now) > 0
               THEN DATEDIFF(SECOND, ws.StartTime, @Now) ELSE 0 END AS elapsedSeconds
        FROM ArtistWorkStatusLog ws
        LEFT JOIN TaskMaster t ON ws.RelatedTaskID = t.TaskID
        LEFT JOIN ProjectMaster pm ON ws.RelatedProjectID = pm.ProjectId
        WHERE ws.UserID = @UserId AND ws.EndTime IS NULL
          AND NOT (
            ws.StartTime < @WindowStart
            AND (ws.StartTime < @CrossDayCutoff OR DATEDIFF(SECOND, ws.StartTime, @Now) > @MaxCrossDayStatusSec)
          )
        ORDER BY ws.StartTime DESC, ws.StatusLogID DESC
      `),
    pool.request()
      .input('UserId', sql.BigInt, parsedUserId)
      .input('WorkDate', sql.Date, bounds.workDateYmd)
      .input('NowStr', sql.VarChar(30), bounds.nowSqlIst)
      .query(`
        DECLARE @Now DATETIME2 = CONVERT(DATETIME2, @NowStr, 120);
        SELECT
          ISNULL(SUM(CASE WHEN StatusType = 'BREAK' THEN
            CASE
              WHEN EndTime IS NOT NULL THEN ISNULL(DurationSeconds, CASE WHEN DATEDIFF(SECOND, StartTime, EndTime) > 0 THEN DATEDIFF(SECOND, StartTime, EndTime) ELSE 0 END)
              ELSE CASE WHEN DATEDIFF(SECOND, StartTime, @Now) > 0 THEN DATEDIFF(SECOND, StartTime, @Now) ELSE 0 END
            END
          ELSE 0 END), 0) AS todayBreakSeconds,
          ISNULL(SUM(CASE WHEN StatusType = 'IDLE' THEN
            CASE
              WHEN EndTime IS NOT NULL THEN ISNULL(DurationSeconds, CASE WHEN DATEDIFF(SECOND, StartTime, EndTime) > 0 THEN DATEDIFF(SECOND, StartTime, EndTime) ELSE 0 END)
              ELSE CASE WHEN DATEDIFF(SECOND, StartTime, @Now) > 0 THEN DATEDIFF(SECOND, StartTime, @Now) ELSE 0 END
            END
          ELSE 0 END), 0) AS todayIdleSeconds
        FROM ArtistWorkStatusLog
        WHERE UserID = @UserId AND WorkDate = @WorkDate
      `)
  ]);

  const activeRow = activeRes.recordset?.[0] || null;
  const todayRow = todayRes.recordset?.[0] || { todayBreakSeconds: 0, todayIdleSeconds: 0 };

  const currentStatus = activeRow ? activeRow.statusType : 'WORKING';

  return {
    ok: true,
    initialized: true,
    currentStatus,
    statusLabel: formatStatusLabel(currentStatus),
    activeSession: activeRow ? {
      statusLogId: Number(activeRow.statusLogId),
      statusType: activeRow.statusType,
      statusLabel: formatStatusLabel(activeRow.statusType),
      workDate: activeRow.workDate,
      startTime: activeRow.startTime,
      elapsedSeconds: Number(activeRow.elapsedSeconds || 0),
      relatedTaskId: activeRow.relatedTaskId ? Number(activeRow.relatedTaskId) : null,
      relatedTaskCode: activeRow.relatedTaskCode || null,
      relatedProjectId: activeRow.relatedProjectId ? Number(activeRow.relatedProjectId) : null,
      relatedProjectName: activeRow.relatedProjectName || null,
      notes: activeRow.notes || null
    } : null,
    todayBreakSeconds: Number(todayRow.todayBreakSeconds || 0),
    todayIdleSeconds: Number(todayRow.todayIdleSeconds || 0),
    activeTaskTimer
  };
}

/**
 * Starts a manual BREAK or IDLE session for the authenticated user.
 * Safely pauses any active task timer (TimeLog) up to this timestamp and captures
 * its verified TaskID & ProjectId if present (never guessing a project if none was running).
 */
async function startWorkStatus(userId, statusType, notes = null, customPool = null) {
  const normalizedType = String(statusType || '').toUpperCase().trim();
  if (!VALID_STATUS_TYPES.includes(normalizedType)) {
    return { ok: false, httpCode: 400, error: 'INVALID_STATUS_TYPE', message: 'Status type must be BREAK or IDLE.' };
  }

  const parsedUserId = parseInt(userId, 10);
  if (isNaN(parsedUserId) || parsedUserId <= 0) {
    return { ok: false, httpCode: 401, error: 'UNAUTHORIZED', message: 'Invalid authenticated user token.' };
  }

  const pool = await getPool(customPool);
  const tableExists = await hasWorkStatusTable(pool);
  if (!tableExists) {
    return {
      ok: false,
      httpCode: 503,
      error: 'WORK_STATUS_NOT_INITIALIZED',
      message: 'ArtistWorkStatusLog table has not been initialized in this database yet.'
    };
  }

  const transaction = new sql.Transaction(pool);
  await transaction.begin();

  try {
    await acquireArtistDailyLock(transaction, parsedUserId);

    const bounds = getWorkdayBounds();
    const existingReq = new sql.Request(transaction);
    existingReq.input('UserId', sql.BigInt, parsedUserId);
    existingReq.input('WindowStartStr', sql.VarChar(30), bounds.windowStartSqlIst);
    existingReq.input('NowStr', sql.VarChar(30), bounds.nowSqlIst);
    existingReq.input('MaxCrossDayStatusSec', sql.Int, MAX_CROSS_DAY_WORK_STATUS_SECONDS);
    const existingRes = await existingReq.query(`
      DECLARE @Now DATETIME2 = CONVERT(DATETIME2, @NowStr, 120);
      DECLARE @WindowStart DATETIME2 = CONVERT(DATETIME2, @WindowStartStr, 120);
      DECLARE @CrossDayCutoff DATETIME2 = DATEADD(SECOND, -@MaxCrossDayStatusSec, @WindowStart);
      SELECT TOP 1 StatusLogID, StatusType, StartTime,
             CASE WHEN DATEDIFF(SECOND, StartTime, @Now) > 0
                  THEN DATEDIFF(SECOND, StartTime, @Now) ELSE 0 END AS ElapsedSeconds,
             CASE
               WHEN StartTime < @WindowStart
                 AND (StartTime < @CrossDayCutoff OR DATEDIFF(SECOND, StartTime, @Now) > @MaxCrossDayStatusSec)
               THEN 1 ELSE 0
             END AS IsStalePreviousDay
      FROM ArtistWorkStatusLog WITH (UPDLOCK, HOLDLOCK)
      WHERE UserID = @UserId AND EndTime IS NULL
    `);

    if (existingRes.recordset && existingRes.recordset.length > 0) {
      const open = existingRes.recordset[0];
      if (open.IsStalePreviousDay) {
        // Safely close stale abandoned prior-day session so the unique active-session index is freed cleanly
        await closeActiveWorkStatusInTx(transaction, parsedUserId, 'STALE_AUTO_CLOSED');
      } else {
        await transaction.rollback();
        return {
          ok: false,
          httpCode: 409,
          error: 'ACTIVE_STATUS_EXISTS',
          message: `You are already in ${formatStatusLabel(open.StatusType)} status. Resume work before starting another session.`,
          activeSession: {
            statusLogId: Number(open.StatusLogID),
            statusType: open.StatusType,
            statusLabel: formatStatusLabel(open.StatusType),
            startTime: open.StartTime,
            elapsedSeconds: Number(open.ElapsedSeconds || 0)
          }
        };
      }
    }

    // Lock open task timers belonging strictly to this artist and evaluate age safely
    // Timers older than MAX_PAUSEABLE_TIMER_SECONDS (default 16h) are skipped to prevent
    // crediting 24+ hours to abandoned previous-day sessions, while preserving midnight-crossing shifts <= 16h.
    const openTimerReq = new sql.Request(transaction);
    openTimerReq.input('UserId', sql.BigInt, parsedUserId);
    const openTimersRes = await openTimerReq.query(`
      SELECT
        tl.TimeLogID,
        tl.TaskID,
        tl.StartTime,
        DATEDIFF(SECOND, tl.StartTime, GETDATE()) AS AgeSeconds,
        t.TaskCode,
        pm.ProjectId
      FROM TimeLog tl WITH (UPDLOCK, HOLDLOCK)
      INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
      LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
      LEFT JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
      WHERE tl.UserID = @UserId AND tl.EndTime IS NULL
      ORDER BY tl.StartTime DESC, tl.TimeLogID DESC
    `);

    const openTimers = openTimersRes.recordset || [];
    const pausedTimers = [];
    const skippedStaleTimers = [];

    for (const timer of openTimers) {
      const initialAgeSec = Number(timer.AgeSeconds || 0);
      if (initialAgeSec > MAX_PAUSEABLE_TIMER_SECONDS) {
        skippedStaleTimers.push({
          timeLogId: Number(timer.TimeLogID),
          taskId: Number(timer.TaskID),
          taskCode: timer.TaskCode || null,
          projectId: timer.ProjectId ? Number(timer.ProjectId) : null,
          startTime: timer.StartTime,
          ageHours: Number((initialAgeSec / 3600.0).toFixed(2))
        });
        continue;
      }

      const stopReq = new sql.Request(transaction);
      stopReq.input('TimeLogId', sql.BigInt, timer.TimeLogID);
      stopReq.input('UserId', sql.BigInt, parsedUserId);
      stopReq.input('MaxAgeSec', sql.Int, MAX_PAUSEABLE_TIMER_SECONDS);
      const stopRes = await stopReq.query(`
        DECLARE @Now DATETIME2 = GETDATE();
        DECLARE @Start DATETIME2;
        SELECT @Start = StartTime
        FROM TimeLog
        WHERE TimeLogID = @TimeLogId AND UserID = @UserId AND EndTime IS NULL;

        IF @Start IS NOT NULL
        BEGIN
          DECLARE @Seconds INT = DATEDIFF(SECOND, @Start, @Now);
          IF @Seconds <= @MaxAgeSec
          BEGIN
            DECLARE @Hours DECIMAL(10,2) = CASE
              WHEN @Seconds <= 0 THEN 0.00
              WHEN CAST(@Seconds AS DECIMAL(10,2)) / 3600.00 < 0.01 THEN 0.01
              ELSE ROUND(CAST(@Seconds AS DECIMAL(10,2)) / 3600.00, 2)
            END;

            UPDATE TimeLog
            SET EndTime = @Now,
                HoursWorked = @Hours
            OUTPUT INSERTED.TimeLogID, INSERTED.TaskID, INSERTED.StartTime, INSERTED.EndTime, INSERTED.HoursWorked
            WHERE TimeLogID = @TimeLogId AND UserID = @UserId AND EndTime IS NULL;
          END
        END
      `);

      const stopped = stopRes.recordset?.[0];
      if (stopped) {
        pausedTimers.push({
          timeLogId: Number(stopped.TimeLogID),
          taskId: Number(stopped.TaskID),
          taskCode: timer.TaskCode || null,
          projectId: timer.ProjectId ? Number(timer.ProjectId) : null,
          startTime: stopped.StartTime,
          endTime: stopped.EndTime,
          hoursWorked: parseFloat(stopped.HoursWorked || 0)
        });
      } else {
        skippedStaleTimers.push({
          timeLogId: Number(timer.TimeLogID),
          taskId: Number(timer.TaskID),
          taskCode: timer.TaskCode || null,
          projectId: timer.ProjectId ? Number(timer.ProjectId) : null,
          startTime: timer.StartTime,
          ageHours: Number((Math.max(0, initialAgeSec) / 3600.0).toFixed(2))
        });
      }
    }

    // Only attribute Break/Idle to a project when all paused active timers agree on a single ProjectId
    const distinctProjectIds = Array.from(
      new Set(pausedTimers.map((p) => p.projectId).filter((id) => id !== null && id !== undefined))
    );
    const relatedProjectId = distinctProjectIds.length === 1 ? distinctProjectIds[0] : null;
    const relatedTaskId =
      pausedTimers.length === 1
        ? pausedTimers[0].taskId
        : (distinctProjectIds.length === 1 ? pausedTimers[0].taskId : null);

    // Fetch user's current department for accurate departmental reporting
    const deptReq = new sql.Request(transaction);
    deptReq.input('UserId', sql.BigInt, parsedUserId);
    const deptRes = await deptReq.query(`SELECT HomeDepartmentId FROM UserMaster WHERE UserId = @UserId`);
    const departmentId = deptRes.recordset?.[0]?.HomeDepartmentId || null;

    const cleanNotes = notes && String(notes).trim() ? String(notes).trim().slice(0, 500) : null;

    const insertReq = new sql.Request(transaction);
    insertReq.input('UserId', sql.BigInt, parsedUserId);
    insertReq.input('StatusType', sql.VarChar(20), normalizedType);
    insertReq.input('WorkDate', sql.Date, bounds.workDateYmd);
    insertReq.input('RelatedTaskId', sql.BigInt, relatedTaskId);
    insertReq.input('RelatedProjectId', sql.BigInt, relatedProjectId);
    insertReq.input('DepartmentId', sql.BigInt, departmentId);
    insertReq.input('Notes', sql.NVarChar(500), cleanNotes);

    const insertRes = await insertReq.query(`
      INSERT INTO ArtistWorkStatusLog
        (UserID, StatusType, WorkDate, StartTime, EndTime, DurationSeconds, RelatedTaskID, RelatedProjectID, DepartmentID, Notes, CreatedDate)
      OUTPUT INSERTED.StatusLogID
      VALUES
        (@UserId, @StatusType, @WorkDate, GETDATE(), NULL, NULL, @RelatedTaskId, @RelatedProjectId, @DepartmentId, @Notes, GETDATE())
    `);

    const insertedStatusLogId = insertRes.recordset?.[0]?.StatusLogID || null;
    try {
      await checkAndFlagAttendanceConflictInTx(transaction, {
        userId: parsedUserId,
        workDateYmd: bounds.workDateYmd,
        activitySource: 'WORK_STATUS',
        activityReferenceId: insertedStatusLogId,
        hoursWorked: 0
      });
    } catch (conflictErr) {
      console.warn('[workStatusService] Non-fatal leave conflict flag check:', conflictErr?.message);
    }

    await transaction.commit();

    const state = await getMyWorkStatus(parsedUserId, pool);
    return {
      ...state,
      pausedTimers,
      skippedStaleTimers,
      message: `${formatStatusLabel(normalizedType)} started.${
        pausedTimers.length > 0 ? ` Paused ${pausedTimers.length} active task timer(s).` : ''
      }${skippedStaleTimers.length > 0 ? ` Skipped ${skippedStaleTimers.length} stale timer(s) older than ${MAX_PAUSEABLE_TIMER_HOURS}h.` : ''}`
    };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) {}
    if (err.number === 2601 || err.number === 2627) {
      return {
        ok: false,
        httpCode: 409,
        error: 'ACTIVE_STATUS_EXISTS',
        message: 'An active Break or Idle session already exists.'
      };
    }
    throw err;
  }
}

/**
 * Resumes work by closing the active Break/Idle session.
 * Never automatically restarts any paused TimeLog task timer.
 */
async function resumeWorkStatus(userId, customPool = null) {
  const parsedUserId = parseInt(userId, 10);
  if (isNaN(parsedUserId) || parsedUserId <= 0) {
    return { ok: false, httpCode: 401, error: 'UNAUTHORIZED', message: 'Invalid authenticated user token.' };
  }

  const pool = await getPool(customPool);
  const tableExists = await hasWorkStatusTable(pool);
  if (!tableExists) {
    return {
      ok: false,
      httpCode: 503,
      error: 'WORK_STATUS_NOT_INITIALIZED',
      message: 'ArtistWorkStatusLog table has not been initialized in this database yet.'
    };
  }

  const transaction = new sql.Transaction(pool);
  await transaction.begin();

  let closedSession = null;
  try {
    await acquireArtistDailyLock(transaction, parsedUserId);
    closedSession = await closeActiveWorkStatusInTx(transaction, parsedUserId, 'RESUME_WORK');
    await transaction.commit();
  } catch (err) {
    try { await transaction.rollback(); } catch (_) {}
    throw err;
  }

  const state = await getMyWorkStatus(parsedUserId, pool);
  return {
    ...state,
    alreadyWorking: !closedSession,
    closedSession,
    message: closedSession
      ? `${closedSession.statusLabel} ended. You are now Working (start your task timer manually when ready).`
      : 'You are currently in Working status.'
  };
}

/**
 * Closes any open Break/Idle record on explicit user logout without failing logout flow.
 */
async function closeActiveWorkStatusOnLogout(userId, customPool = null) {
  const parsedUserId = parseInt(userId, 10);
  if (isNaN(parsedUserId) || parsedUserId <= 0) return null;

  const pool = await getPool(customPool);
  const tableExists = await hasWorkStatusTable(pool);
  if (!tableExists) return null;

  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const closed = await closeActiveWorkStatusInTx(transaction, parsedUserId, 'LOGOUT');
    await transaction.commit();
    return closed;
  } catch (err) {
    try { await transaction.rollback(); } catch (_) {}
    console.error('[closeActiveWorkStatusOnLogout] Error:', err);
    return null;
  }
}

module.exports = {
  VALID_STATUS_TYPES,
  hasWorkStatusTable,
  closeActiveWorkStatusInTx,
  getMyWorkStatus,
  startWorkStatus,
  resumeWorkStatus,
  closeActiveWorkStatusOnLogout
};
