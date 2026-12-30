/**
 * Builds the correlated SQL subquery expression that resolves Shot/Task Complexity
 * from ImportBatchRow without modifying or inventing DB values.
 *
 * Resolution rules:
 * 1. Considers only APPROVED, non-deleted ImportBatches matching the Project
 *    (by ProjectID, or by ProjectCode/ProjectName if legacy ProjectID is NULL)
 *    and ShotCode (ShotName or ClientShotName, trimmed).
 * 2. Ignores NULL or whitespace-only Complexity rows so an empty re-import does not
 *    hide a valid Complexity value.
 * 3. Prioritizes exact Sequence/Reel Episode match (0), then blank Episode (1),
 *    then cross-episode project fallback (2) for historical sequence mismatches,
 *    breaking ties by most recent CreatedDate / BatchRowID.
 * 4. Returns 'Not Set' (or configured fallbackLabel) only when genuinely missing.
 */
function buildComplexitySelectSql({
  projectIdExpr = 'pm.ProjectId',
  projectCodeExpr = 'pm.ProjectCode',
  projectNameExpr = 'pm.ProjectName',
  shotCodeExpr = 's.ShotCode',
  sequenceCodeExpr = 'seq.SequenceCode',
  reelNameExpr = 'r.ReelName',
  fallbackLabel = "'Not Set'"
} = {}) {
  const innerQuery = `
    SELECT TOP 1 ibr.Complexity
    FROM ImportBatchRow ibr
    INNER JOIN ImportBatch ib ON ib.ImportBatchID = ibr.ImportBatchID
    WHERE (
      ib.ProjectID = ${projectIdExpr}
      OR (
        ib.ProjectID IS NULL
        AND (
          LTRIM(RTRIM(ibr.Project)) = ${projectCodeExpr}
          OR LTRIM(RTRIM(ibr.Project)) = ${projectNameExpr}
        )
      )
    )
    AND (
      LTRIM(RTRIM(ibr.ShotName)) = ${shotCodeExpr}
      OR LTRIM(RTRIM(ibr.ClientShotName)) = ${shotCodeExpr}
    )
    AND ib.ImportStatus = 'APPROVED'
    AND (ib.IsDeleted = 0 OR ib.IsDeleted IS NULL)
    AND ibr.Complexity IS NOT NULL
    AND LTRIM(RTRIM(ibr.Complexity)) <> ''
    ORDER BY
      CASE
        WHEN (LTRIM(RTRIM(ibr.Episode)) = ${sequenceCodeExpr} OR LTRIM(RTRIM(ibr.Episode)) = ${reelNameExpr}) THEN 0
        WHEN (ibr.Episode IS NULL OR LTRIM(RTRIM(ibr.Episode)) = '') THEN 1
        ELSE 2
      END ASC,
      ibr.CreatedDate DESC,
      ibr.BatchRowID DESC
  `;

  if (fallbackLabel === null || fallbackLabel === 'NULL') {
    return `NULLIF(LTRIM(RTRIM((${innerQuery}))), '')`;
  }

  return `ISNULL(NULLIF(LTRIM(RTRIM((${innerQuery}))), ''), ${fallbackLabel})`;
}

module.exports = {
  buildComplexitySelectSql
};
