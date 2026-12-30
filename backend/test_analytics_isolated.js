const assert = require('assert');

/**
 * Isolated Unit Test Suite for Analytics Task-Level Aggregations
 * Demonstrates that multi-artist assignments NEVER multiply task estimates,
 * actual hours, status counts, or overdue counts.
 * Zero database writes.
 */

// Define 7 test tasks covering all required test cases:
const testTasks = [
  // 1. Task with 1 artist (In Progress)
  { TaskID: 1, TaskCode: 'T1_ONE_ARTIST', EstimatedHours: 16, StatusID: 2, DueDate: '2026-12-01' },
  // 2. Task with 2 artists (In Progress, Overdue)
  { TaskID: 2, TaskCode: 'T2_TWO_ARTISTS', EstimatedHours: 24, StatusID: 2, DueDate: '2026-10-01' },
  // 3. Task with 3 artists (In Progress)
  { TaskID: 3, TaskCode: 'T3_THREE_ARTISTS', EstimatedHours: 40, StatusID: 2, DueDate: '2026-12-01' },
  // 4. Task with 2 artists and multiple TimeLogs (Assigned)
  { TaskID: 4, TaskCode: 'T4_MULTI_TIMELOGS', EstimatedHours: 32, StatusID: 1, DueDate: '2026-12-15' },
  // 5. Task with no assignments (Unassigned)
  { TaskID: 5, TaskCode: 'T5_UNASSIGNED', EstimatedHours: 8, StatusID: null, DueDate: '2026-12-20' },
  // 6. Tasks in other workflow statuses:
  // Review task
  { TaskID: 6, TaskCode: 'T6_REVIEW', EstimatedHours: 12, StatusID: 3, DueDate: '2026-12-05' },
  // Rework task
  { TaskID: 7, TaskCode: 'T7_REWORK', EstimatedHours: 16, StatusID: 5, DueDate: '2026-12-05' },
  // Completed task with 2 artists
  { TaskID: 8, TaskCode: 'T8_COMPLETED', EstimatedHours: 24, StatusID: 4, DueDate: '2026-11-01' }
];

const testAssignments = [
  // Task 1: 1 artist
  { AssignmentID: 101, TaskID: 1, UserID: 1001, TargetHours: 16 },
  // Task 2: 2 artists
  { AssignmentID: 102, TaskID: 2, UserID: 1001, TargetHours: 12 },
  { AssignmentID: 103, TaskID: 2, UserID: 1002, TargetHours: 12 },
  // Task 3: 3 artists
  { AssignmentID: 104, TaskID: 3, UserID: 1001, TargetHours: 16 },
  { AssignmentID: 105, TaskID: 3, UserID: 1002, TargetHours: 16 },
  { AssignmentID: 106, TaskID: 3, UserID: 1003, TargetHours: 8 },
  // Task 4: 2 artists
  { AssignmentID: 107, TaskID: 4, UserID: 1001, TargetHours: 16 },
  { AssignmentID: 108, TaskID: 4, UserID: 1002, TargetHours: 16 },
  // Task 6: 1 artist
  { AssignmentID: 109, TaskID: 6, UserID: 1001, TargetHours: 12 },
  // Task 7: 1 artist
  { AssignmentID: 110, TaskID: 7, UserID: 1001, TargetHours: 16 },
  // Task 8: 2 artists
  { AssignmentID: 111, TaskID: 8, UserID: 1001, TargetHours: 12 },
  { AssignmentID: 112, TaskID: 8, UserID: 1002, TargetHours: 12 }
];

const testTimeLogs = [
  // Task 1: 1 session (8 hrs)
  { TimeLogID: 1, TaskID: 1, UserID: 1001, HoursWorked: 8.0 },
  // Task 2: 2 sessions, 1 for User 1001 (6 hrs), 1 for User 1002 (6 hrs) -> total 12 hrs
  { TimeLogID: 2, TaskID: 2, UserID: 1001, HoursWorked: 6.0 },
  { TimeLogID: 3, TaskID: 2, UserID: 1002, HoursWorked: 6.0 },
  // Task 3: 3 sessions -> total 20 hrs
  { TimeLogID: 4, TaskID: 3, UserID: 1001, HoursWorked: 8.0 },
  { TimeLogID: 5, TaskID: 3, UserID: 1002, HoursWorked: 8.0 },
  { TimeLogID: 6, TaskID: 3, UserID: 1003, HoursWorked: 4.0 },
  // Task 4: multiple sessions for both users -> total 15 hrs
  { TimeLogID: 7, TaskID: 4, UserID: 1001, HoursWorked: 5.0 },
  { TimeLogID: 8, TaskID: 4, UserID: 1001, HoursWorked: 5.0 },
  { TimeLogID: 9, TaskID: 4, UserID: 1002, HoursWorked: 5.0 }
];

// SIMULATION 1: The Defective Raw Join (Before Fix)
function runDefectiveRawJoin(tasks, assignments, timelogs) {
  // Join tasks to assignments directly
  const joinedRows = [];
  tasks.forEach(t => {
    const assigns = assignments.filter(a => a.TaskID === t.TaskID);
    if (assigns.length === 0) {
      joinedRows.push({ ...t, assignment: null });
    } else {
      assigns.forEach(a => joinedRows.push({ ...t, assignment: a }));
    }
  });

  // Pre-aggregate timelogs per task
  const tlMap = {};
  timelogs.forEach(tl => {
    tlMap[tl.TaskID] = (tlMap[tl.TaskID] || 0) + tl.HoursWorked;
  });

  let totalEstHours = 0;
  let totalActHours = 0;
  let overdueCount = 0;
  let unassigned = 0;
  let assigned = 0;
  let inProgress = 0;
  let review = 0;
  let completed = 0;
  let rework = 0;

  const now = new Date('2026-11-24T12:00:00Z');

  joinedRows.forEach(row => {
    totalEstHours += row.EstimatedHours;
    totalActHours += (tlMap[row.TaskID] || 0);

    const isOverdue = row.DueDate && new Date(row.DueDate) < now && (row.StatusID === null || row.StatusID !== 4);
    if (isOverdue) overdueCount++;

    if (row.assignment === null) unassigned++;
    else if (row.StatusID === 1) assigned++;
    else if (row.StatusID === 2) inProgress++;
    else if (row.StatusID === 3) review++;
    else if (row.StatusID === 4) completed++;
    else if (row.StatusID === 5) rework++;
  });

  return {
    rowCount: joinedRows.length,
    totalEstHours,
    totalActHours,
    overdueCount,
    unassigned,
    assigned,
    inProgress,
    review,
    completed,
    rework,
    statusTotal: unassigned + assigned + inProgress + review + completed + rework
  };
}

// SIMULATION 2: The Corrected Grouped Subquery (After Fix)
function runCorrectedGroupedJoin(tasks, assignments, timelogs) {
  // Pre-group assignments per task: SUM(TargetHours), COUNT(AssignmentID)
  const taGrouped = {};
  assignments.forEach(a => {
    if (!taGrouped[a.TaskID]) {
      taGrouped[a.TaskID] = { targetHours: 0, count: 0 };
    }
    taGrouped[a.TaskID].targetHours += a.TargetHours;
    taGrouped[a.TaskID].count += 1;
  });

  // Pre-aggregate timelogs per task
  const tlMap = {};
  timelogs.forEach(tl => {
    tlMap[tl.TaskID] = (tlMap[tl.TaskID] || 0) + tl.HoursWorked;
  });

  let totalEstHours = 0;
  let totalTgtHours = 0;
  let totalActHours = 0;
  let overdueCount = 0;
  let unassigned = 0;
  let assigned = 0;
  let inProgress = 0;
  let review = 0;
  let completed = 0;
  let rework = 0;

  const now = new Date('2026-11-24T12:00:00Z');

  tasks.forEach(t => {
    const ta = taGrouped[t.TaskID] || { targetHours: 0, count: 0 };
    totalEstHours += t.EstimatedHours;
    totalTgtHours += ta.targetHours;
    totalActHours += (tlMap[t.TaskID] || 0);

    const isOverdue = t.DueDate && new Date(t.DueDate) < now && (t.StatusID === null || t.StatusID !== 4);
    if (isOverdue) overdueCount++;

    if (ta.count === 0) unassigned++;
    else if (t.StatusID === 1) assigned++;
    else if (t.StatusID === 2) inProgress++;
    else if (t.StatusID === 3) review++;
    else if (t.StatusID === 4) completed++;
    else if (t.StatusID === 5) rework++;
  });

  return {
    distinctTasks: tasks.length,
    totalEstHours,
    totalTgtHours,
    totalActHours,
    overdueCount,
    unassigned,
    assigned,
    inProgress,
    review,
    completed,
    rework,
    statusTotal: unassigned + assigned + inProgress + review + completed + rework
  };
}

function runTests() {
  console.log('--- STARTING ISOLATED ANALYTICS TESTS ---');

  const before = runDefectiveRawJoin(testTasks, testAssignments, testTimeLogs);
  const after = runCorrectedGroupedJoin(testTasks, testAssignments, testTimeLogs);

  console.log('Before Fix (Defective Raw Join):');
  console.log(before);
  console.log('\nAfter Fix (Grouped Subquery):');
  console.log(after);

  // 1. Prove distinct task count
  assert.strictEqual(after.distinctTasks, 8, 'Must be 8 distinct tasks');
  assert.strictEqual(before.rowCount, 13, 'Defective join had 13 rows due to duplicates');
  console.log('✓ Check 1: Exactly 8 distinct tasks are processed');

  // 2. Prove task estimates are counted once per task
  // Sum of EstimatedHours in testTasks: 16 + 24 + 40 + 32 + 8 + 12 + 16 + 24 = 172 hours
  assert.strictEqual(after.totalEstHours, 172, 'EstimatedHours must be exactly 172');
  assert(before.totalEstHours > 172, 'Defective join inflated EstimatedHours (was ' + before.totalEstHours + ')');
  console.log('✓ Check 2: Task estimates counted once (172 hrs / 21.5 Bid), not inflated');

  // 3. Prove TimeLog actual hours are counted once per task
  // Distinct actual hours: 8 + 12 + 20 + 15 = 55 hours
  assert.strictEqual(after.totalActHours, 55, 'Actual hours must be exactly 55');
  assert(before.totalActHours > 55, 'Defective join inflated actual hours (was ' + before.totalActHours + ')');
  console.log('✓ Check 3: Actual TimeLog hours counted once (55 hrs / 6.875 Bid), not multiplied');

  // 4. Prove overdue tasks are counted once
  // Only Task 2 is overdue (DueDate: 2026-10-01, StatusID: 2). Task 8 is Completed (StatusID: 4) so not overdue.
  assert.strictEqual(after.overdueCount, 1, 'Only Task 2 is overdue');
  assert.strictEqual(before.overdueCount, 2, 'Defective join counted Task 2 twice because it has 2 artists');
  console.log('✓ Check 4: Overdue tasks counted once per task, not multiplied by artist count');

  // 5. Prove tasks with no assignments are correctly categorized as Unassigned
  assert.strictEqual(after.unassigned, 1, 'Task 5 is unassigned');
  console.log('✓ Check 5: Unassigned task accurately categorized');

  // 6. Prove every workflow status is counted once
  assert.strictEqual(after.assigned, 1, 'Task 4 is Assigned');
  assert.strictEqual(after.inProgress, 3, 'Tasks 1, 2, 3 are In Progress');
  assert.strictEqual(after.review, 1, 'Task 6 is Review');
  assert.strictEqual(after.rework, 1, 'Task 7 is Rework');
  assert.strictEqual(after.completed, 1, 'Task 8 is Completed');
  console.log('✓ Check 6: All workflow statuses categorized with exact distinct task counts');

  // 7. Prove status distribution total equals distinct tasks
  assert.strictEqual(after.statusTotal, 8, 'Status total must equal 8');
  assert.strictEqual(before.statusTotal, 13, 'Defective join status total was 13');
  console.log('✓ Check 7: Status breakdown sum (8) matches active task count (8)');

  console.log('\nALL ISOLATED ANALYTICS TESTS PASSED SUCCESSFULLY!');
}

runTests();
