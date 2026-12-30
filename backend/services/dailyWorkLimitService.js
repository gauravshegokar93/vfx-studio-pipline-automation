const { sql, config } = require('../config/db');
const { syncTaskMasterStatusInTx } = require('../utils/taskStatusHelper');

const DEFAULT_DAILY_WORK_LIMIT_SECONDS = 9 * 60 * 60; // 32400 seconds (9 hours)
const MAX_ACTIVE_CONTINUOUS_TIMER_SECONDS = Math.max(1, parseInt(process.env.MAX_PAUSEABLE_TIMER_HOURS || '16', 10) || 16) * 3600;
const MAX_CROSS_DAY_WORK_STATUS_SECONDS = Math.max(0, parseInt(process.env.MAX_CROSS_DAY_WORK_STATUS_SECONDS || String(4 * 3600), 10) || 4 * 3600);
const STUDIO_TIMEZONE = 'Asia/Kolkata';
const IST_OFFSET_MS = 330 * 60 * 1000;
const ENFORCED_ROLES = new Set(['Artist', 'QC Artist']);

function getDailyLimitSeconds() {
  const raw = parseInt(process.env.DAILY_WORK_LIMIT_SECONDS || String(DEFAULT_DAILY_WORK_LIMIT_SECONDS), 10);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_DAILY_WORK_LIMIT_SECONDS;
}

function getShiftResetConfig() {
  const hour = Math.min(23, Math.max(0, parseInt(process.env.STUDIO_SHIFT_START_HOUR || '0', 10) || 0));
  const minute = Math.min(59, Math.max(0, parseInt(process.env.STUDIO_SHIFT_START_MINUTE || '0', 10) || 0));
  return { hour, minute };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toIstParts(utcMs) {
  const d = new Date(utcMs + IST_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth(),
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    dayOfWeek: d.getUTCDay(), // 0 = Sun, 1..6 = Mon..Sat
  };
}

function formatSqlDateTimeIst(utcMs) {
  const p = toIstParts(utcMs);
  return `${p.year}-${pad2(p.month + 1)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`;
}

function formatYmdIst(utcMs) {
  const p = toIstParts(utcMs);
  return `${p.year}-${pad2(p.month + 1)}-${pad2(p.day)}`;
}

function formatNextResetDisplay(utcMs) {
  return new Date(utcMs).toLocaleString('en-IN', {
    timeZone: STUDIO_TIMEZONE,
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }) + ' IST';
}

/**
 * Computes the active studio workday window [windowStartUtcMs, windowEndUtcMs)
 * in Asia/Kolkata (IST) respecting STUDIO_SHIFT_START_HOUR / MINUTE and
 * studio Mon-Sat working schedule (Sunday excluded for next eligible workday).
 */
function getWorkdayBounds(nowDate = new Date(), shiftCfg = getShiftResetConfig()) {
  const nowMs = nowDate.getTime();
  const p = toIstParts(nowMs);
  const todayShiftUtcMs = Date.UTC(p.year, p.month, p.day, shiftCfg.hour, shiftCfg.minute, 0, 0) - IST_OFFSET_MS;

  const windowStartMs = nowMs < todayShiftUtcMs ? (todayShiftUtcMs - 86400000) : todayShiftUtcMs;
  const windowEndMs = windowStartMs + 86400000;

  // Studio working week is Monday-Saturday; advance past Sunday (0) for next eligible working day
  let nextResetMs = windowEndMs;
  while (toIstParts(nextResetMs).dayOfWeek === 0) {
    nextResetMs += 86400000;
  }

  return {
    nowMs,
    nowSqlIst: formatSqlDateTimeIst(nowMs),
    workDateYmd: formatYmdIst(windowStartMs),
    windowStartMs,
    windowEndMs,
    windowStartSqlIst: formatSqlDateTimeIst(windowStartMs),
    windowEndSqlIst: formatSqlDateTimeIst(windowEndMs),
    nextResetMs,
    nextResetAtIso: new Date(nextResetMs).toISOString(),
    nextResetDisplay: formatNextResetDisplay(nextResetMs),
    shiftStartTime: `${pad2(shiftCfg.hour)}:${pad2(shiftCfg.minute)} IST`,
  };
}

function formatDurationHuman(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  return `${h}h ${pad2(m)}m`;
}

function formatDailyTotalHuman(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  return m === 0 ? `${h}h` : `${h}h ${pad2(m)}m`;
}

function mergeIntervals(intervals = []) {
  const valid = [];
  for (const item of intervals) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const s = Math.floor(Number(item[0]));
    const e = Math.floor(Number(item[1]));
    if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
      valid.push([s, e]);
    }
  }
  if (valid.length === 0) return [];
  valid.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const merged = [[valid[0][0], valid[0][1]]];
  for (let i = 1; i < valid.length; i++) {
    const [s, e] = valid[i];
    const last = merged[merged.length - 1];
    if (s <= last[1]) {
      if (e > last[1]) last[1] = e;
    } else {
      merged.push([s, e]);
    }
  }
  return merged;
}

function subtractIntervals(targets = [], occupied = []) {
  if (!targets.length) return [];
  if (!occupied.length) return targets.map(([s, e]) => [s, e]);

  const occ = mergeIntervals(occupied);
  const result = [];
  let j = 0;

  for (const [ts, te] of mergeIntervals(targets)) {
    let cur = ts;
    while (j < occ.length && occ[j][1] <= cur) {
      j++;
    }
    let k = j;
    while (k < occ.length && occ[k][0] < te) {
      const [os, oe] = occ[k];
      if (os > cur) {
        result.push([cur, Math.min(os, te)]);
      }
      cur = Math.max(cur, oe);
      if (cur >= te) break;
      k++;
    }
    if (cur < te) {
      result.push([cur, te]);
    }
  }
  return result;
}

function sumIntervalSeconds(intervals = []) {
  let total = 0;
  for (const [s, e] of intervals) {
    if (e > s) total += (e - s);
  }
  return total;
}

/**
 * Computes non-overlapping Working, Idle, and Break durations inside a workday window.
 * Priority when overlapping clock intervals exist: Working > Idle > Break.
 * Manual point TimeLog entries (no clock span) add directly to Working Time.
 */
function computeDailyBreakdownFromIntervals({
  windowDurationSec = 86400,
  workingIntervals = [],
  manualWorkingSeconds = 0,
  idleIntervals = [],
  breakIntervals = [],
}) {
  const maxEnd = Math.max(0, Math.floor(windowDurationSec || 0));
  const clampList = (list) =>
    (list || [])
      .map(([s, e]) => [Math.max(0, Math.floor(s)), Math.min(maxEnd, Math.floor(e))])
      .filter(([s, e]) => e > s);

  const mergedWorking = mergeIntervals(clampList(workingIntervals));
  const timedWorkingSeconds = sumIntervalSeconds(mergedWorking);
  const safeManualSeconds = Math.max(0, Math.round(manualWorkingSeconds || 0));
  const workingSeconds = timedWorkingSeconds + safeManualSeconds;

  const mergedIdleRaw = mergeIntervals(clampList(idleIntervals));
  const disjointIdle = subtractIntervals(mergedIdleRaw, mergedWorking);
  const idleSeconds = sumIntervalSeconds(disjointIdle);

  const occupiedBeforeBreak = mergeIntervals([...mergedWorking, ...disjointIdle]);
  const mergedBreakRaw = mergeIntervals(clampList(breakIntervals));
  const disjointBreak = subtractIntervals(mergedBreakRaw, occupiedBeforeBreak);
  const breakSeconds = sumIntervalSeconds(disjointBreak);

  const totalSeconds = workingSeconds + idleSeconds + breakSeconds;

  return {
    workingSeconds,
    timedWorkingSeconds,
    manualWorkingSeconds: safeManualSeconds,
    idleSeconds,
    breakSeconds,
    totalSeconds,
  };
}

function buildDailyLimitPayload({
  workingSeconds = 0,
  idleSeconds = 0,
  breakSeconds = 0,
  usedSeconds,
  limitSeconds,
  bounds,
  autoPausedTask = null,
  roleEnforced = true,
}) {
  const clampedWorking = Math.max(0, Math.floor(workingSeconds || 0));
  const clampedIdle = Math.max(0, Math.floor(idleSeconds || 0));
  const clampedBreak = Math.max(0, Math.floor(breakSeconds || 0));
  const combinedFromParts = clampedWorking + clampedIdle + clampedBreak;
  const clampedUsed = usedSeconds !== undefined && usedSeconds !== null
    ? Math.max(0, Math.floor(usedSeconds))
    : combinedFromParts;
  const remainingSeconds = Math.max(0, limitSeconds - clampedUsed);
  const utilizationPercent = limitSeconds > 0
    ? Math.min(100, Math.round((clampedUsed / limitSeconds) * 1000) / 10)
    : 0;
  const limitReached = roleEnforced && clampedUsed >= limitSeconds;

  return {
    limitSeconds,
    limitHours: Number((limitSeconds / 3600).toFixed(2)),
    workingSeconds: clampedWorking,
    workingHours: Number((clampedWorking / 3600).toFixed(2)),
    workingDisplay: formatDurationHuman(clampedWorking),
    idleSeconds: clampedIdle,
    idleHours: Number((clampedIdle / 3600).toFixed(2)),
    idleDisplay: formatDurationHuman(clampedIdle),
    breakSeconds: clampedBreak,
    breakHours: Number((clampedBreak / 3600).toFixed(2)),
    breakDisplay: formatDurationHuman(clampedBreak),
    totalSeconds: clampedUsed,
    usedSeconds: clampedUsed,
    usedHours: Number((clampedUsed / 3600).toFixed(2)),
    remainingSeconds,
    remainingHours: Number((remainingSeconds / 3600).toFixed(2)),
    utilizationPercent,
    limitReached,
    roleEnforced,
    workDate: bounds.workDateYmd,
    timezone: STUDIO_TIMEZONE,
    shiftStartTime: bounds.shiftStartTime,
    nextResetAt: bounds.nextResetAtIso,
    nextResetDisplay: bounds.nextResetDisplay,
    usedDisplay: formatDailyTotalHuman(clampedUsed),
    limitDisplay: `${Math.round(limitSeconds / 3600)}h`,
    remainingDisplay: formatDailyTotalHuman(remainingSeconds),
    autoPausedTask,
  };
}

async function acquireArtistDailyLock(transaction, userId) {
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
 * Computes non-overlapping Working (TimeLog), Idle, and Break (ArtistWorkStatusLog)
 * durations inside the current studio workday window, guarding against stale abandoned sessions.
 */
async function queryDailyTimeLogsInTx(transaction, userId, bounds) {
  const req = new sql.Request(transaction);
  req.input('UserId', sql.BigInt, userId);
  req.input('WorkDate', sql.Date, bounds.workDateYmd);
  req.input('WindowStartStr', sql.VarChar(30), bounds.windowStartSqlIst);
  req.input('WindowEndStr', sql.VarChar(30), bounds.windowEndSqlIst);
  req.input('NowStr', sql.VarChar(30), bounds.nowSqlIst);
  req.input('MaxOpenAgeSec', sql.Int, MAX_ACTIVE_CONTINUOUS_TIMER_SECONDS);
  req.input('MaxCrossDayStatusSec', sql.Int, MAX_CROSS_DAY_WORK_STATUS_SECONDS);

  const res = await req.query(`
    DECLARE @WindowStart DATETIME2 = CONVERT(DATETIME2, @WindowStartStr, 120);
    DECLARE @WindowEnd DATETIME2 = CONVERT(DATETIME2, @WindowEndStr, 120);
    DECLARE @Now DATETIME2 = CONVERT(DATETIME2, @NowStr, 120);
    DECLARE @EffectiveEnd DATETIME2 = CASE WHEN @Now < @WindowEnd THEN @Now ELSE @WindowEnd END;
    DECLARE @WindowSpanSec INT = CASE
      WHEN DATEDIFF(SECOND, @WindowStart, @EffectiveEnd) > 0 THEN DATEDIFF(SECOND, @WindowStart, @EffectiveEnd)
      ELSE 0
    END;
    DECLARE @CrossDayStatusCutoff DATETIME2 = DATEADD(SECOND, -@MaxCrossDayStatusSec, @WindowStart);

    SELECT @WindowSpanSec AS WindowSpanSec;

    SELECT
      tl.TimeLogID,
      tl.TaskID,
      t.TaskCode,
      t.TaskName,
      tl.WorkDate,
      tl.StartTime,
      tl.EndTime,
      tl.HoursWorked,
      CASE
        WHEN tl.EndTime IS NULL AND tl.StartTime < @WindowStart AND DATEDIFF(SECOND, tl.StartTime, @Now) > @MaxOpenAgeSec THEN 1
        WHEN tl.EndTime IS NOT NULL AND tl.StartTime < @WindowStart AND DATEDIFF(SECOND, tl.StartTime, tl.EndTime) > @MaxOpenAgeSec THEN 1
        ELSE 0
      END AS IsStaleCrossDay,
      CASE
        WHEN tl.EndTime IS NOT NULL AND DATEDIFF(SECOND, tl.StartTime, tl.EndTime) <= 0 THEN
          CASE WHEN tl.WorkDate = @WorkDate THEN CAST(ROUND(ISNULL(tl.HoursWorked, 0) * 3600.0, 0) AS INT) ELSE 0 END
        ELSE 0
      END AS ManualSecondsToday,
      CASE
        WHEN tl.EndTime IS NULL THEN
          CASE
            WHEN tl.StartTime < @WindowStart AND DATEDIFF(SECOND, tl.StartTime, @Now) > @MaxOpenAgeSec THEN 0
            ELSE DATEDIFF(SECOND, @WindowStart, CASE WHEN tl.StartTime > @WindowStart THEN tl.StartTime ELSE @WindowStart END)
          END
        WHEN DATEDIFF(SECOND, tl.StartTime, tl.EndTime) > 0 AND tl.EndTime > @WindowStart AND tl.StartTime < @EffectiveEnd THEN
          CASE
            WHEN tl.StartTime < @WindowStart AND DATEDIFF(SECOND, tl.StartTime, tl.EndTime) > @MaxOpenAgeSec THEN 0
            ELSE DATEDIFF(SECOND, @WindowStart, CASE WHEN tl.StartTime > @WindowStart THEN tl.StartTime ELSE @WindowStart END)
          END
        ELSE 0
      END AS IntervalStartSec,
      CASE
        WHEN tl.EndTime IS NULL THEN
          CASE
            WHEN tl.StartTime < @WindowStart AND DATEDIFF(SECOND, tl.StartTime, @Now) > @MaxOpenAgeSec THEN 0
            ELSE @WindowSpanSec
          END
        WHEN DATEDIFF(SECOND, tl.StartTime, tl.EndTime) > 0 AND tl.EndTime > @WindowStart AND tl.StartTime < @EffectiveEnd THEN
          CASE
            WHEN tl.StartTime < @WindowStart AND DATEDIFF(SECOND, tl.StartTime, tl.EndTime) > @MaxOpenAgeSec THEN 0
            WHEN tl.StartTime >= @WindowStart AND tl.EndTime <= @WindowEnd
              AND tl.HoursWorked IS NOT NULL
              AND ABS(DATEDIFF(SECOND, tl.StartTime, tl.EndTime) - CAST(ROUND(tl.HoursWorked * 3600.0, 0) AS INT)) > 60
            THEN DATEDIFF(SECOND, @WindowStart, tl.StartTime) + CAST(ROUND(ISNULL(tl.HoursWorked, 0) * 3600.0, 0) AS INT)
            ELSE DATEDIFF(SECOND, @WindowStart, CASE WHEN tl.EndTime < @EffectiveEnd THEN tl.EndTime ELSE @EffectiveEnd END)
          END
        ELSE 0
      END AS IntervalEndSec
    FROM TimeLog tl WITH (UPDLOCK, HOLDLOCK)
    LEFT JOIN TaskMaster t ON tl.TaskID = t.TaskID
    WHERE tl.UserID = @UserId
      AND (
        tl.EndTime IS NULL
        OR tl.WorkDate = @WorkDate
        OR (tl.EndTime > @WindowStart AND tl.StartTime < @EffectiveEnd)
      )
    ORDER BY tl.TimeLogID ASC;

    IF OBJECT_ID('dbo.ArtistWorkStatusLog', 'U') IS NOT NULL
    BEGIN
      SELECT
        ws.StatusLogID,
        ws.StatusType,
        ws.StartTime,
        ws.EndTime,
        ws.DurationSeconds,
        CASE
          -- Exclude unclosed/abandoned prior-day Break/Idle sessions (started before today's shift and > 4h cross-midnight grace)
          WHEN ws.StartTime < @WindowStart
            AND (ws.StartTime < @CrossDayStatusCutoff OR DATEDIFF(SECOND, ws.StartTime, ISNULL(ws.EndTime, @Now)) > @MaxCrossDayStatusSec)
            THEN 0
          WHEN ws.EndTime IS NULL THEN
            DATEDIFF(SECOND, @WindowStart, CASE WHEN ws.StartTime > @WindowStart THEN ws.StartTime ELSE @WindowStart END)
          WHEN DATEDIFF(SECOND, ws.StartTime, ws.EndTime) > 0 AND ws.EndTime > @WindowStart AND ws.StartTime < @EffectiveEnd THEN
            DATEDIFF(SECOND, @WindowStart, CASE WHEN ws.StartTime > @WindowStart THEN ws.StartTime ELSE @WindowStart END)
          ELSE 0
        END AS IntervalStartSec,
        CASE
          WHEN ws.StartTime < @WindowStart
            AND (ws.StartTime < @CrossDayStatusCutoff OR DATEDIFF(SECOND, ws.StartTime, ISNULL(ws.EndTime, @Now)) > @MaxCrossDayStatusSec)
            THEN 0
          WHEN ws.EndTime IS NULL THEN
            @WindowSpanSec
          WHEN DATEDIFF(SECOND, ws.StartTime, ws.EndTime) > 0 AND ws.EndTime > @WindowStart AND ws.StartTime < @EffectiveEnd THEN
            CASE
              WHEN ws.StartTime >= @WindowStart AND ws.EndTime <= @WindowEnd
                AND ws.DurationSeconds IS NOT NULL
                AND ABS(DATEDIFF(SECOND, ws.StartTime, ws.EndTime) - ws.DurationSeconds) > 60
              THEN DATEDIFF(SECOND, @WindowStart, ws.StartTime) + ws.DurationSeconds
              ELSE DATEDIFF(SECOND, @WindowStart, CASE WHEN ws.EndTime < @EffectiveEnd THEN ws.EndTime ELSE @EffectiveEnd END)
            END
          ELSE 0
        END AS IntervalEndSec
      FROM ArtistWorkStatusLog ws WITH (UPDLOCK, HOLDLOCK)
      WHERE ws.UserID = @UserId
        AND ws.StatusType IN ('IDLE', 'BREAK')
        AND (
          ws.EndTime IS NULL
          OR (ws.EndTime > @WindowStart AND ws.StartTime < @EffectiveEnd)
        )
      ORDER BY ws.StatusLogID ASC;
    END
    ELSE
    BEGIN
      SELECT TOP 0 CAST(0 AS BIGINT) AS StatusLogID, CAST('' AS VARCHAR(20)) AS StatusType,
        0 AS IntervalStartSec, 0 AS IntervalEndSec;
    END
  `);

  const windowSpanSec = Math.max(0, Number(res.recordsets?.[0]?.[0]?.WindowSpanSec || 0));
  const timeLogRows = res.recordsets?.[1] || [];
  const workStatusRows = res.recordsets?.[2] || [];

  const workingIntervals = [];
  const closedWorkingIntervals = [];
  let manualWorkingSeconds = 0;
  let openSeconds = 0;
  const openRows = [];

  for (const r of timeLogRows) {
    manualWorkingSeconds += Math.max(0, Number(r.ManualSecondsToday || 0));
    const s = Math.max(0, Math.min(windowSpanSec, Number(r.IntervalStartSec || 0)));
    const e = Math.max(0, Math.min(windowSpanSec, Number(r.IntervalEndSec || 0)));
    const sec = Math.max(0, e - s);

    if (sec > 0) {
      workingIntervals.push([s, e]);
      if (r.EndTime !== null) {
        closedWorkingIntervals.push([s, e]);
      }
    }

    if (r.EndTime === null) {
      openSeconds += sec;
      if (!r.IsStaleCrossDay && (sec > 0 || (r.StartTime && r.TaskID))) {
        openRows.push({
          timeLogId: Number(r.TimeLogID),
          taskId: Number(r.TaskID),
          taskCode: r.TaskCode,
          taskName: r.TaskName,
          startTime: r.StartTime,
          secondsToday: sec,
        });
      }
    }
  }

  const idleIntervals = [];
  const breakIntervals = [];
  for (const ws of workStatusRows) {
    const s = Math.max(0, Math.min(windowSpanSec, Number(ws.IntervalStartSec || 0)));
    const e = Math.max(0, Math.min(windowSpanSec, Number(ws.IntervalEndSec || 0)));
    if (e <= s) continue;
    const statusType = String(ws.StatusType || '').toUpperCase();
    if (statusType === 'IDLE') idleIntervals.push([s, e]);
    else if (statusType === 'BREAK') breakIntervals.push([s, e]);
  }

  const breakdown = computeDailyBreakdownFromIntervals({
    windowDurationSec: windowSpanSec,
    workingIntervals,
    manualWorkingSeconds,
    idleIntervals,
    breakIntervals,
  });

  const closedOnlyWorkingSec =
    sumIntervalSeconds(mergeIntervals(closedWorkingIntervals)) + manualWorkingSeconds;

  return {
    windowSpanSec,
    closedSeconds: closedOnlyWorkingSec,
    openSeconds,
    workingSeconds: breakdown.workingSeconds,
    idleSeconds: breakdown.idleSeconds,
    breakSeconds: breakdown.breakSeconds,
    totalSeconds: breakdown.totalSeconds,
    openRows,
  };
}

/**
 * Checks the artist's daily working total inside an active SQL transaction.
 * If an enforced artist (>= 9 hours) still has an open active TimeLog contributing today,
 * automatically pauses the active TimeLog at exact cap duration, saves exact HoursWorked,
 * keeps TaskAssignment.StatusID = 2 (Paused), and syncs TaskMaster.
 */
async function enforceDailyWorkLimitInTx(transaction, userId, nowOverride = null) {
  const userReq = new sql.Request(transaction);
  userReq.input('UserId', sql.BigInt, userId);
  const userRes = await userReq.query(`
    SELECT TOP 1 r.RoleName
    FROM UserMaster u
    LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
    WHERE u.UserId = @UserId
  `);
  const roleName = String(userRes.recordset?.[0]?.RoleName || '').trim();
  const roleEnforced = ENFORCED_ROLES.has(roleName);

  const nowDate = nowOverride instanceof Date ? nowOverride : new Date();
  const bounds = getWorkdayBounds(nowDate);
  const limitSeconds = getDailyLimitSeconds();
  let usage = await queryDailyTimeLogsInTx(transaction, userId, bounds);

  let autoPausedTask = null;

  if (roleEnforced && usage.totalSeconds >= limitSeconds && usage.openRows.length > 0) {
    // Remaining allowance available before the active open timer(s) pushed combined total (Working + Idle + Break) to/past 9h
    const remainingBeforeOpen = Math.max(
      0,
      limitSeconds - (usage.closedSeconds + usage.idleSeconds + usage.breakSeconds)
    );

    // Close open active TimeLog(s) contributing today, capping total so daily worked time does not overrun 9h
    let remainingToAllocate = remainingBeforeOpen;
    for (const openLog of usage.openRows) {
      if (openLog.secondsToday <= 0) continue;

      const allowedSecondsForLog = Math.min(openLog.secondsToday, remainingToAllocate);
      remainingToAllocate = Math.max(0, remainingToAllocate - allowedSecondsForLog);

      // Cap EndTime at exact limit boundary when exceeded
      const excessSeconds = Math.max(0, openLog.secondsToday - allowedSecondsForLog);

      const closeReq = new sql.Request(transaction);
      closeReq.input('TimeLogId', sql.BigInt, openLog.timeLogId);
      closeReq.input('UserId', sql.BigInt, userId);
      closeReq.input('NowStr', sql.VarChar(30), bounds.nowSqlIst);
      closeReq.input('ExcessSec', sql.Int, excessSeconds);
      closeReq.input('WindowStartStr', sql.VarChar(30), bounds.windowStartSqlIst);

      const closeRes = await closeReq.query(`
        DECLARE @Now DATETIME2 = CONVERT(DATETIME2, @NowStr, 120);
        DECLARE @WindowStart DATETIME2 = CONVERT(DATETIME2, @WindowStartStr, 120);
        DECLARE @TargetEnd DATETIME2 = DATEADD(SECOND, -@ExcessSec, @Now);
        DECLARE @Start DATETIME2;
        SELECT @Start = StartTime FROM TimeLog WHERE TimeLogID = @TimeLogId AND UserID = @UserId AND EndTime IS NULL;

        IF @Start IS NOT NULL
        BEGIN
          IF @TargetEnd < @Start SET @TargetEnd = @Start;
          IF @TargetEnd < @WindowStart AND @Start >= @WindowStart SET @TargetEnd = @Start;

          DECLARE @TotalSec INT = DATEDIFF(SECOND, @Start, @TargetEnd);
          DECLARE @Hours DECIMAL(10,2) = CASE
            WHEN @TotalSec <= 0 THEN 0.00
            WHEN CAST(@TotalSec AS DECIMAL(10,2)) / 3600.00 < 0.01 THEN 0.01
            ELSE ROUND(CAST(@TotalSec AS DECIMAL(10,2)) / 3600.00, 2)
          END;

          UPDATE TimeLog
          SET EndTime = @TargetEnd,
              HoursWorked = @Hours,
              Remarks = CASE
                WHEN Remarks IS NULL OR LTRIM(RTRIM(Remarks)) = '' THEN 'Auto-paused (9h daily limit reached)'
                WHEN Remarks LIKE '%9h daily limit%' THEN Remarks
                ELSE LEFT(Remarks + ' [Auto-paused at 9h daily limit]', 500)
              END
          OUTPUT INSERTED.TimeLogID, INSERTED.TaskID, INSERTED.StartTime, INSERTED.EndTime, INSERTED.HoursWorked
          WHERE TimeLogID = @TimeLogId AND UserID = @UserId AND EndTime IS NULL;
        END
      `);

      const closed = closeRes.recordset?.[0];
      if (closed) {
        // Ensure assignment stays in StatusID = 2 (Paused) and TaskMaster is synced
        const assignReq = new sql.Request(transaction);
        assignReq.input('TaskId', sql.BigInt, openLog.taskId);
        assignReq.input('UserId', sql.BigInt, userId);
        await assignReq.query(`
          UPDATE TaskAssignment
          SET StatusID = 2
          WHERE AssignmentID = (
            SELECT TOP 1 AssignmentID
            FROM TaskAssignment
            WHERE TaskID = @TaskId AND UserID = @UserId
            ORDER BY AssignmentID DESC
          )
          AND StatusID IN (1, 5);
        `);

        await syncTaskMasterStatusInTx(transaction, openLog.taskId, userId);

        autoPausedTask = {
          timeLogId: Number(closed.TimeLogID),
          taskId: Number(closed.TaskID),
          taskCode: openLog.taskCode,
          taskName: openLog.taskName,
          startTime: closed.StartTime,
          endTime: closed.EndTime,
          hoursWorked: parseFloat(closed.HoursWorked || 0),
        };
      }
    }

    usage = await queryDailyTimeLogsInTx(transaction, userId, bounds);
  }

  return buildDailyLimitPayload({
    workingSeconds: usage.workingSeconds,
    idleSeconds: usage.idleSeconds,
    breakSeconds: usage.breakSeconds,
    usedSeconds: usage.totalSeconds,
    limitSeconds,
    bounds,
    autoPausedTask,
    roleEnforced,
  });
}

/**
 * Pool-level atomic check & enforcement used by GET endpoints and background sweeper.
 */
async function checkAndEnforceDailyWorkLimit(userId, customPool = null, nowOverride = null) {
  const pool = customPool || await sql.connect(config);
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    await acquireArtistDailyLock(transaction, userId);
    const summary = await enforceDailyWorkLimitInTx(transaction, userId, nowOverride);
    await transaction.commit();
    return summary;
  } catch (err) {
    try { await transaction.rollback(); } catch (_) {}
    throw err;
  }
}

/**
 * Sweeps all users currently holding an open TimeLog and auto-pauses anyone >= 9h.
 * Safe to invoke periodically from server.js.
 */
async function sweepActiveTimersForDailyLimit(customPool = null) {
  const pool = customPool || await sql.connect(config);
  const openUsersRes = await pool.request().query(`
    SELECT DISTINCT tl.UserID
    FROM TimeLog tl
    INNER JOIN UserMaster u ON tl.UserID = u.UserId
    LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
    WHERE tl.EndTime IS NULL
      AND r.RoleName IN ('Artist', 'QC Artist')
  `);

  const autoPaused = [];
  for (const row of openUsersRes.recordset || []) {
    try {
      const res = await checkAndEnforceDailyWorkLimit(Number(row.UserID), pool);
      if (res.autoPausedTask) {
        autoPaused.push({ userId: Number(row.UserID), ...res.autoPausedTask });
      }
    } catch (err) {
      console.error(`[dailyWorkLimitService.sweep] User ${row.UserID} check error:`, err.message);
    }
  }
  return autoPaused;
}

module.exports = {
  DEFAULT_DAILY_WORK_LIMIT_SECONDS,
  MAX_CROSS_DAY_WORK_STATUS_SECONDS,
  STUDIO_TIMEZONE,
  getDailyLimitSeconds,
  getShiftResetConfig,
  getWorkdayBounds,
  mergeIntervals,
  subtractIntervals,
  computeDailyBreakdownFromIntervals,
  buildDailyLimitPayload,
  acquireArtistDailyLock,
  enforceDailyWorkLimitInTx,
  checkAndEnforceDailyWorkLimit,
  sweepActiveTimersForDailyLimit,
};
