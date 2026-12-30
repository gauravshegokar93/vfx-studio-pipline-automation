-- =========================================================================================
-- FINAL PRODUCTION REPAIR SCRIPT — FMK BATCH 62 HIERARCHY REALIGNMENT
-- Target Database: VFX_ERP
-- Target Project: FMK (ProjectId = 1)
-- Target Batch: 62 (SMR_FMK_NetFX_PKG01_20261103.xlsx)
-- Script File: backend/scripts/repair_fmk_batch62_hierarchy_final_review.sql
-- 
-- STATUS: PROPOSED FOR DBA REVIEW ONLY — DO NOT EXECUTE AUTOMATICALLY
-- 
-- CONCURRENCY RACE ELIMINATION & SAFETY ARCHITECTURE:
-- 1. Full Transactional Boundary: Complete ACID isolation; any error triggers immediate ROLLBACK.
-- 2. Strict Hierarchical Lock Acquisition (TABLOCKX, HOLDLOCK):
--    - To eliminate race windows where ShotMaster or ImportBatchRow could be modified between
--      validation and repair, exclusive table locks are acquired immediately at the beginning
--      of the transaction BEFORE any validation queries run:
--      ReelMaster -> SequenceMaster -> ShotMaster -> ImportBatch -> ImportBatchRow
--    - Locking Order matches the application transaction hierarchy in approveBatch, stageBatch,
--      and updateRow, guaranteeing deadlock-free serialization.
-- 3. Elimination of Non-Deterministic String Matching:
--    - Investigation of Batch 62 in ImportBatchRow proved that ShotName and ClientShotName are 100%
--      identical across all 31 records.
--    - The loose OR condition has been completely replaced with exact dual validation:
--      r.ShotName = m.ShotCode AND r.ClientShotName = m.ShotCode.
-- 4. Multi-Column Baseline Protection for Batch 10074:
--    - Shots 32–37 are verified across SequenceId, ShotCode, FrameStart, FrameEnd, and Duration
--      both pre-repair and post-repair, ensuring zero collateral modification across foreign batches.
-- 5. Exact Update Count Verification:
--    - Validates exactly 28 intended updates (R2=21, R3=6, R4=1) across the 31 Batch 62 records,
--      preserving the 3 untouched records (Shot 1 on R1, Shots 26 & 30 on R3).
-- 6. Atomic Hierarchy Rechecking:
--    - Rechecks existence under the held exclusive lock before any MAX(ID)+1 allocation.
-- 7. Programmatic Post-Repair Row-by-Row Assertions:
--    - Every one of the 31 individual shots is verified against its target sequence and reel.
--    - COMMIT TRANSACTION occurs strictly after every single programmatic assertion passes.
-- =========================================================================================

SET NOCOUNT ON;
SET XACT_ABORT ON;

BEGIN TRANSACTION;

BEGIN TRY
    PRINT '===================================================================';
    PRINT 'STAGE 1: LOCK ACQUISITION, PRECONDITIONS & TRUTH TABLE VALIDATION...';
    PRINT '===================================================================';

    DECLARE @ProjectId BIGINT = 1;
    DECLARE @BatchId BIGINT = 62;

    -- 1.0 Acquire Exclusive Table Locks in Strict Hierarchical Order
    -- Sequence matches application transaction hierarchy:
    -- ReelMaster -> SequenceMaster -> ShotMaster -> ImportBatch -> ImportBatchRow
    SELECT TOP 1 1 FROM ReelMaster WITH (TABLOCKX, HOLDLOCK);
    SELECT TOP 1 1 FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK);
    SELECT TOP 1 1 FROM ShotMaster WITH (TABLOCKX, HOLDLOCK);
    SELECT TOP 1 1 FROM ImportBatch WITH (TABLOCKX, HOLDLOCK);
    SELECT TOP 1 1 FROM ImportBatchRow WITH (TABLOCKX, HOLDLOCK);
    PRINT 'Exclusive table locks acquired across all critical tables in strict hierarchical order.';

    -- 1.1 Verify Project FMK exists
    IF NOT EXISTS (SELECT 1 FROM ProjectMaster WHERE ProjectId = @ProjectId AND ProjectCode = 'FMK')
    BEGIN
        RAISERROR('Precondition failed: Project FMK (ID 1) not found.', 16, 1);
    END;

    -- 1.2 Verify Batch 62 exists and belongs to FMK
    IF NOT EXISTS (SELECT 1 FROM ImportBatch WITH (TABLOCKX, HOLDLOCK) WHERE ImportBatchID = @BatchId AND ProjectID = @ProjectId)
    BEGIN
        RAISERROR('Precondition failed: ImportBatch 62 not found or does not belong to Project FMK.', 16, 1);
    END;

    -- 1.3 Verify SequenceId 1 belongs to Reel R1 in ProjectId 1
    IF NOT EXISTS (
        SELECT 1 
        FROM SequenceMaster seq WITH (TABLOCKX, HOLDLOCK)
        JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId
        WHERE seq.SequenceId = 1 
          AND r.ReelName = 'R1' 
          AND r.ProjectId = @ProjectId
    )
    BEGIN
        RAISERROR('Precondition failed: SequenceId 1 does not belong to Reel R1 in ProjectId 1.', 16, 1);
    END;

    -- 1.4 Verify SequenceId 2 belongs to Reel R3 in ProjectId 1
    IF NOT EXISTS (
        SELECT 1 
        FROM SequenceMaster seq WITH (TABLOCKX, HOLDLOCK)
        JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId
        WHERE seq.SequenceId = 2 
          AND r.ReelName = 'R3' 
          AND r.ProjectId = @ProjectId
    )
    BEGIN
        RAISERROR('Precondition failed: SequenceId 2 does not belong to Reel R3 in ProjectId 1.', 16, 1);
    END;

    -- 1.5 Populate Verified Expected Mapping Truth Table (All 31 shots from Batch 62)
    DECLARE @ExpectedMapping TABLE (
        ShotId BIGINT PRIMARY KEY,
        ShotCode VARCHAR(100),
        BatchRowID BIGINT,
        RowNumber INT,
        Episode VARCHAR(50),
        InitialSequenceId BIGINT,
        TargetSequenceId BIGINT NULL
    );

    INSERT INTO @ExpectedMapping (ShotId, ShotCode, BatchRowID, RowNumber, Episode, InitialSequenceId) VALUES
    (1,  'FMK_R1_000_0065',  504, 2,  'R1', 1),
    (2,  'FMK_R2_000_0105',  505, 3,  'R2', 1),
    (3,  'FMK_R2_000_0133A', 506, 4,  'R2', 1),
    (4,  'FMK_R2_000_0133B', 507, 5,  'R2', 1),
    (5,  'FMK_R2_000_0133C', 508, 6,  'R2', 1),
    (6,  'FMK_R2_000_0133D', 509, 7,  'R2', 1),
    (7,  'FMK_R2_000_0135',  510, 8,  'R2', 1),
    (8,  'FMK_R2_000_0137A', 511, 9,  'R2', 1),
    (9,  'FMK_R2_000_0137B', 512, 10, 'R2', 1),
    (10, 'FMK_R2_000_0137C', 513, 11, 'R2', 1),
    (11, 'FMK_R2_000_0137D', 514, 12, 'R2', 1),
    (12, 'FMK_R2_000_0137E', 515, 13, 'R2', 1),
    (13, 'FMK_R2_000_0145A', 516, 14, 'R2', 1),
    (14, 'FMK_R2_000_0145B', 517, 15, 'R2', 1),
    (15, 'FMK_R2_000_0145C', 518, 16, 'R2', 1),
    (16, 'FMK_R2_000_0145D', 519, 17, 'R2', 1),
    (17, 'FMK_R2_000_0145E', 520, 18, 'R2', 1),
    (18, 'FMK_R2_000_0145F', 521, 19, 'R2', 1),
    (19, 'FMK_R2_000_0145G', 522, 20, 'R2', 1),
    (20, 'FMK_R2_000_0145H', 523, 21, 'R2', 1),
    (21, 'FMK_R2_000_0145I', 524, 22, 'R2', 1),
    (22, 'FMK_R2_000_0145J', 525, 23, 'R2', 1),
    (23, 'FMK_R3_000_0055A', 526, 24, 'R3', 1),
    (24, 'FMK_R3_000_0055B', 527, 25, 'R3', 1),
    (25, 'FMK_R3_000_0055C', 528, 26, 'R3', 1),
    (26, 'FMK_R3_000_0105',  529, 27, 'R3', 2),
    (27, 'FMK_R3_000_0216',  530, 28, 'R3', 1),
    (28, 'FMK_R3_000_0218',  531, 29, 'R3', 1),
    (29, 'FMK_R3_000_0245',  532, 30, 'R3', 1),
    (30, 'FMK_R3_000_0260',  533, 31, 'R3', 2),
    (31, 'FMK_R4_000_0030',  534, 32, 'R4', 1);

    -- 1.6 Precondition: Exact 1-to-1 match against actual ImportBatchRow records
    -- Explicitly validates both ShotName AND ClientShotName, eliminating loose OR matching
    IF EXISTS (
        SELECT m.ShotId
        FROM @ExpectedMapping m
        LEFT JOIN ImportBatchRow r WITH (TABLOCKX, HOLDLOCK)
            ON r.BatchRowID = m.BatchRowID 
           AND r.ImportBatchID = @BatchId 
           AND r.RowNumber = m.RowNumber 
           AND r.Episode = m.Episode 
           AND r.ShotName = m.ShotCode
           AND r.ClientShotName = m.ShotCode
        WHERE r.BatchRowID IS NULL
    )
    BEGIN
        RAISERROR('Precondition failed: Truth mapping differs from actual ImportBatchRow records.', 16, 1);
    END;

    -- 1.7 Precondition: Exact 1-to-1 match against ShotMaster initial state
    IF EXISTS (
        SELECT m.ShotId
        FROM @ExpectedMapping m
        LEFT JOIN ShotMaster s WITH (TABLOCKX, HOLDLOCK)
            ON s.ShotId = m.ShotId 
           AND s.ShotCode = m.ShotCode 
           AND s.SequenceId = m.InitialSequenceId
        WHERE s.ShotId IS NULL
    )
    BEGIN
        RAISERROR('Precondition failed: Truth mapping differs from actual ShotMaster records.', 16, 1);
    END;

    -- 1.8 Verify Batch 62 has exactly 31 rows in ImportBatchRow
    DECLARE @TotalBatchRows INT;
    SELECT @TotalBatchRows = COUNT(*) FROM ImportBatchRow WITH (TABLOCKX, HOLDLOCK) WHERE ImportBatchID = @BatchId;
    IF @TotalBatchRows <> 31
    BEGIN
        RAISERROR('Precondition failed: Expected exactly 31 rows in ImportBatchRow for Batch 62, found %d.', 16, 1, @TotalBatchRows);
    END;

    -- 1.9 Baseline Protection for Batch 10074 records (ShotIds 32-37) across all core columns
    DECLARE @ExpectedBatch10074 TABLE (
        ShotId BIGINT PRIMARY KEY,
        SequenceId BIGINT,
        ShotCode VARCHAR(100),
        FrameStart INT,
        FrameEnd INT,
        Duration INT
    );
    INSERT INTO @ExpectedBatch10074 (ShotId, SequenceId, ShotCode, FrameStart, FrameEnd, Duration) VALUES
    (32, 1, 'FMK_R1_000_0063', 1001, 1036, 36),
    (33, 1, 'FMK_R3_000_0225', 1001, 1063, 63),
    (34, 1, 'FMK_R5_000_0125', 1001, 1082, 82),
    (35, 1, 'FMK_R2_000_0133E', 1001, 1064, 64),
    (36, 1, 'FMK_R3_000_0285', 1001, 1107, 107),
    (37, 1, 'FMK_R3_000_0295', 1001, 1195, 195);

    IF EXISTS (
        SELECT s.ShotId
        FROM ShotMaster s WITH (TABLOCKX, HOLDLOCK)
        JOIN @ExpectedBatch10074 b ON s.ShotId = b.ShotId
        WHERE s.SequenceId <> b.SequenceId
           OR s.ShotCode <> b.ShotCode
           OR ISNULL(s.FrameStart, -1) <> ISNULL(b.FrameStart, -1)
           OR ISNULL(s.FrameEnd, -1) <> ISNULL(b.FrameEnd, -1)
           OR ISNULL(s.Duration, -1) <> ISNULL(b.Duration, -1)
    )
    BEGIN
        RAISERROR('Precondition failed: Batch 10074 baseline records (ShotIds 32-37) differ from expected values.', 16, 1);
    END;

    PRINT 'Precondition checks, lock acquisitions, and truth table validation PASSED.';

    PRINT '===================================================================';
    PRINT 'STAGE 2: ATOMIC HIERARCHY RESOLUTION UNDER TABLOCKX, HOLDLOCK...';
    PRINT '===================================================================';

    -- 2.1 Resolve or Create Reel R2 (Atomic check-lock-allocate under TABLOCKX, HOLDLOCK)
    DECLARE @ReelId_R2 BIGINT;
    DECLARE @ReelCount_R2 INT;

    SELECT @ReelCount_R2 = COUNT(*) 
    FROM ReelMaster WITH (TABLOCKX, HOLDLOCK) 
    WHERE ProjectId = @ProjectId AND ReelName = 'R2';

    IF @ReelCount_R2 > 1
        RAISERROR('Integrity error: Multiple ReelMaster records match R2 for ProjectId 1.', 16, 1);

    IF @ReelCount_R2 = 1
    BEGIN
        SELECT @ReelId_R2 = ReelId 
        FROM ReelMaster WITH (TABLOCKX, HOLDLOCK) 
        WHERE ProjectId = @ProjectId AND ReelName = 'R2';
        PRINT 'ReelMaster R2 already exists (ReelId: ' + CAST(@ReelId_R2 AS VARCHAR(10)) + ')';
    END
    ELSE
    BEGIN
        -- Recheck existence under the held exclusive lock to eliminate race conditions
        IF EXISTS (SELECT 1 FROM ReelMaster WITH (TABLOCKX, HOLDLOCK) WHERE ProjectId = @ProjectId AND ReelName = 'R2')
        BEGIN
            SELECT @ReelId_R2 = ReelId 
            FROM ReelMaster WITH (TABLOCKX, HOLDLOCK) 
            WHERE ProjectId = @ProjectId AND ReelName = 'R2';
            PRINT 'ReelMaster R2 resolved on recheck under lock (ReelId: ' + CAST(@ReelId_R2 AS VARCHAR(10)) + ')';
        END
        ELSE
        BEGIN
            SELECT @ReelId_R2 = ISNULL(MAX(ReelId), 0) + 1 FROM ReelMaster WITH (TABLOCKX, HOLDLOCK);
            INSERT INTO ReelMaster (ReelId, ProjectId, ReelName) VALUES (@ReelId_R2, @ProjectId, 'R2');
            PRINT 'Created ReelMaster record for R2 (ReelId: ' + CAST(@ReelId_R2 AS VARCHAR(10)) + ')';
        END
    END;

    -- 2.2 Resolve or Create Sequence R2 (Atomic check-lock-allocate under TABLOCKX, HOLDLOCK)
    DECLARE @SeqId_R2 BIGINT;
    DECLARE @SeqCount_R2_ByCode INT, @SeqCount_R2_ByName INT;
    DECLARE @SeqId_R2_ByCode BIGINT, @SeqId_R2_ByName BIGINT;

    SELECT @SeqCount_R2_ByCode = COUNT(DISTINCT SequenceId) 
    FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK) 
    WHERE ReelId = @ReelId_R2 AND SequenceCode = 'R2';

    SELECT @SeqCount_R2_ByName = COUNT(DISTINCT SequenceId) 
    FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK) 
    WHERE ReelId = @ReelId_R2 AND SequenceName = 'R2';

    IF (@SeqCount_R2_ByCode > 1 OR @SeqCount_R2_ByName > 1)
        RAISERROR('Integrity error: Multiple SequenceMaster records match R2 under ReelId %d.', 16, 1, @ReelId_R2);

    IF (@SeqCount_R2_ByCode = 1 AND @SeqCount_R2_ByName = 1)
    BEGIN
        SELECT @SeqId_R2_ByCode = SequenceId FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK) WHERE ReelId = @ReelId_R2 AND SequenceCode = 'R2';
        SELECT @SeqId_R2_ByName = SequenceId FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK) WHERE ReelId = @ReelId_R2 AND SequenceName = 'R2';

        IF (@SeqId_R2_ByCode <> @SeqId_R2_ByName)
            RAISERROR('Integrity error: SequenceCode and SequenceName for R2 resolve to different records (%d vs %d).', 16, 1, @SeqId_R2_ByCode, @SeqId_R2_ByName);

        SET @SeqId_R2 = @SeqId_R2_ByCode;
        PRINT 'SequenceMaster R2 already exists (SequenceId: ' + CAST(@SeqId_R2 AS VARCHAR(10)) + ')';
    END
    ELSE IF (@SeqCount_R2_ByCode = 0 AND @SeqCount_R2_ByName = 0)
    BEGIN
        -- Recheck existence under the held exclusive lock
        IF EXISTS (
            SELECT 1 FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK) 
            WHERE ReelId = @ReelId_R2 AND (SequenceCode = 'R2' OR SequenceName = 'R2')
        )
        BEGIN
            SELECT @SeqId_R2_ByCode = SequenceId FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK) WHERE ReelId = @ReelId_R2 AND SequenceCode = 'R2';
            SELECT @SeqId_R2_ByName = SequenceId FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK) WHERE ReelId = @ReelId_R2 AND SequenceName = 'R2';
            IF (@SeqId_R2_ByCode IS NULL OR @SeqId_R2_ByName IS NULL OR @SeqId_R2_ByCode <> @SeqId_R2_ByName)
                RAISERROR('Integrity error: Inconsistent SequenceMaster state for R2 detected on recheck under ReelId %d.', 16, 1, @ReelId_R2);

            SET @SeqId_R2 = @SeqId_R2_ByCode;
            PRINT 'SequenceMaster R2 resolved on recheck under lock (SequenceId: ' + CAST(@SeqId_R2 AS VARCHAR(10)) + ')';
        END
        ELSE
        BEGIN
            SELECT @SeqId_R2 = ISNULL(MAX(SequenceId), 0) + 1 FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK);
            INSERT INTO SequenceMaster (SequenceId, ReelId, SequenceCode, SequenceName) VALUES (@SeqId_R2, @ReelId_R2, 'R2', 'R2');
            PRINT 'Created SequenceMaster record for R2 (SequenceId: ' + CAST(@SeqId_R2 AS VARCHAR(10)) + ')';
        END
    END
    ELSE
    BEGIN
        RAISERROR('Integrity error: Inconsistent SequenceMaster state for R2 under ReelId %d (Code matches: %d, Name matches: %d).', 16, 1, @ReelId_R2, @SeqCount_R2_ByCode, @SeqCount_R2_ByName);
    END;

    -- Verify Sequence R2 foreign key to Reel R2 & Project 1
    IF NOT EXISTS (
        SELECT 1 
        FROM SequenceMaster seq WITH (TABLOCKX, HOLDLOCK)
        JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId
        WHERE seq.SequenceId = @SeqId_R2 AND r.ReelId = @ReelId_R2 AND r.ProjectId = @ProjectId AND r.ReelName = 'R2'
    )
        RAISERROR('Validation error: SequenceId %d does not belong to Reel R2 in ProjectId 1.', 16, 1, @SeqId_R2);

    -- 2.3 Resolve or Create Reel R4 (Atomic check-lock-allocate under TABLOCKX, HOLDLOCK)
    DECLARE @ReelId_R4 BIGINT;
    DECLARE @ReelCount_R4 INT;

    SELECT @ReelCount_R4 = COUNT(*) 
    FROM ReelMaster WITH (TABLOCKX, HOLDLOCK) 
    WHERE ProjectId = @ProjectId AND ReelName = 'R4';

    IF @ReelCount_R4 > 1
        RAISERROR('Integrity error: Multiple ReelMaster records match R4 for ProjectId 1.', 16, 1);

    IF @ReelCount_R4 = 1
    BEGIN
        SELECT @ReelId_R4 = ReelId 
        FROM ReelMaster WITH (TABLOCKX, HOLDLOCK) 
        WHERE ProjectId = @ProjectId AND ReelName = 'R4';
        PRINT 'ReelMaster R4 already exists (ReelId: ' + CAST(@ReelId_R4 AS VARCHAR(10)) + ')';
    END
    ELSE
    BEGIN
        IF EXISTS (SELECT 1 FROM ReelMaster WITH (TABLOCKX, HOLDLOCK) WHERE ProjectId = @ProjectId AND ReelName = 'R4')
        BEGIN
            SELECT @ReelId_R4 = ReelId 
            FROM ReelMaster WITH (TABLOCKX, HOLDLOCK) 
            WHERE ProjectId = @ProjectId AND ReelName = 'R4';
            PRINT 'ReelMaster R4 resolved on recheck under lock (ReelId: ' + CAST(@ReelId_R4 AS VARCHAR(10)) + ')';
        END
        ELSE
        BEGIN
            SELECT @ReelId_R4 = ISNULL(MAX(ReelId), 0) + 1 FROM ReelMaster WITH (TABLOCKX, HOLDLOCK);
            INSERT INTO ReelMaster (ReelId, ProjectId, ReelName) VALUES (@ReelId_R4, @ProjectId, 'R4');
            PRINT 'Created ReelMaster record for R4 (ReelId: ' + CAST(@ReelId_R4 AS VARCHAR(10)) + ')';
        END
    END;

    -- 2.4 Resolve or Create Sequence R4 (Atomic check-lock-allocate under TABLOCKX, HOLDLOCK)
    DECLARE @SeqId_R4 BIGINT;
    DECLARE @SeqCount_R4_ByCode INT, @SeqCount_R4_ByName INT;
    DECLARE @SeqId_R4_ByCode BIGINT, @SeqId_R4_ByName BIGINT;

    SELECT @SeqCount_R4_ByCode = COUNT(DISTINCT SequenceId) 
    FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK) 
    WHERE ReelId = @ReelId_R4 AND SequenceCode = 'R4';

    SELECT @SeqCount_R4_ByName = COUNT(DISTINCT SequenceId) 
    FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK) 
    WHERE ReelId = @ReelId_R4 AND SequenceName = 'R4';

    IF (@SeqCount_R4_ByCode > 1 OR @SeqCount_R4_ByName > 1)
        RAISERROR('Integrity error: Multiple SequenceMaster records match R4 under ReelId %d.', 16, 1, @ReelId_R4);

    IF (@SeqCount_R4_ByCode = 1 AND @SeqCount_R4_ByName = 1)
    BEGIN
        SELECT @SeqId_R4_ByCode = SequenceId FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK) WHERE ReelId = @ReelId_R4 AND SequenceCode = 'R4';
        SELECT @SeqId_R4_ByName = SequenceId FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK) WHERE ReelId = @ReelId_R4 AND SequenceName = 'R4';

        IF (@SeqId_R4_ByCode <> @SeqId_R4_ByName)
            RAISERROR('Integrity error: SequenceCode and SequenceName for R4 resolve to different records (%d vs %d).', 16, 1, @SeqId_R4_ByCode, @SeqId_R4_ByName);

        SET @SeqId_R4 = @SeqId_R4_ByCode;
        PRINT 'SequenceMaster R4 already exists (SequenceId: ' + CAST(@SeqId_R4 AS VARCHAR(10)) + ')';
    END
    ELSE IF (@SeqCount_R4_ByCode = 0 AND @SeqCount_R4_ByName = 0)
    BEGIN
        IF EXISTS (
            SELECT 1 FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK) 
            WHERE ReelId = @ReelId_R4 AND (SequenceCode = 'R4' OR SequenceName = 'R4')
        )
        BEGIN
            SELECT @SeqId_R4_ByCode = SequenceId FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK) WHERE ReelId = @ReelId_R4 AND SequenceCode = 'R4';
            SELECT @SeqId_R4_ByName = SequenceId FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK) WHERE ReelId = @ReelId_R4 AND SequenceName = 'R4';
            IF (@SeqId_R4_ByCode IS NULL OR @SeqId_R4_ByName IS NULL OR @SeqId_R4_ByCode <> @SeqId_R4_ByName)
                RAISERROR('Integrity error: Inconsistent SequenceMaster state for R4 detected on recheck under ReelId %d.', 16, 1, @ReelId_R4);

            SET @SeqId_R4 = @SeqId_R4_ByCode;
            PRINT 'SequenceMaster R4 resolved on recheck under lock (SequenceId: ' + CAST(@SeqId_R4 AS VARCHAR(10)) + ')';
        END
        ELSE
        BEGIN
            SELECT @SeqId_R4 = ISNULL(MAX(SequenceId), 0) + 1 FROM SequenceMaster WITH (TABLOCKX, HOLDLOCK);
            INSERT INTO SequenceMaster (SequenceId, ReelId, SequenceCode, SequenceName) VALUES (@SeqId_R4, @ReelId_R4, 'R4', 'R4');
            PRINT 'Created SequenceMaster record for R4 (SequenceId: ' + CAST(@SeqId_R4 AS VARCHAR(10)) + ')';
        END
    END
    ELSE
    BEGIN
        RAISERROR('Integrity error: Inconsistent SequenceMaster state for R4 under ReelId %d (Code matches: %d, Name matches: %d).', 16, 1, @ReelId_R4, @SeqCount_R4_ByCode, @SeqCount_R4_ByName);
    END;

    -- Verify Sequence R4 foreign key to Reel R4 & Project 1
    IF NOT EXISTS (
        SELECT 1 
        FROM SequenceMaster seq WITH (TABLOCKX, HOLDLOCK)
        JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId
        WHERE seq.SequenceId = @SeqId_R4 AND r.ReelId = @ReelId_R4 AND r.ProjectId = @ProjectId AND r.ReelName = 'R4'
    )
        RAISERROR('Validation error: SequenceId %d does not belong to Reel R4 in ProjectId 1.', 16, 1, @SeqId_R4);

    -- 2.5 Resolve Sequence R3 (Strict consistency: Code and Name must resolve to the exact same record, must be SequenceId 2)
    DECLARE @SeqId_R3 BIGINT;
    DECLARE @R3_ByCode BIGINT, @R3_ByName BIGINT;
    DECLARE @R3_CountByCode INT, @R3_CountByName INT;

    SELECT @R3_CountByCode = COUNT(DISTINCT seq.SequenceId)
    FROM SequenceMaster seq WITH (TABLOCKX, HOLDLOCK)
    JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId
    WHERE r.ProjectId = @ProjectId AND r.ReelName = 'R3' AND seq.SequenceCode = 'R3';

    SELECT @R3_CountByName = COUNT(DISTINCT seq.SequenceId)
    FROM SequenceMaster seq WITH (TABLOCKX, HOLDLOCK)
    JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId
    WHERE r.ProjectId = @ProjectId AND r.ReelName = 'R3' AND seq.SequenceName = 'R3';

    IF (@R3_CountByCode <> 1 OR @R3_CountByName <> 1)
    BEGIN
        RAISERROR('Integrity error: Expected exactly 1 SequenceMaster record for R3 in ProjectId 1 (Found by Code: %d, by Name: %d).', 16, 1, @R3_CountByCode, @R3_CountByName);
    END;

    SELECT @R3_ByCode = seq.SequenceId
    FROM SequenceMaster seq WITH (TABLOCKX, HOLDLOCK)
    JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId
    WHERE r.ProjectId = @ProjectId AND r.ReelName = 'R3' AND seq.SequenceCode = 'R3';

    SELECT @R3_ByName = seq.SequenceId
    FROM SequenceMaster seq WITH (TABLOCKX, HOLDLOCK)
    JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId
    WHERE r.ProjectId = @ProjectId AND r.ReelName = 'R3' AND seq.SequenceName = 'R3';

    IF (@R3_ByCode <> @R3_ByName)
    BEGIN
        RAISERROR('Integrity error: SequenceCode and SequenceName for R3 resolve to different records (%d vs %d).', 16, 1, @R3_ByCode, @R3_ByName);
    END;

    SET @SeqId_R3 = @R3_ByCode;

    -- Strict Assertion: Target SequenceId for R3 must be exactly SequenceId 2
    IF @SeqId_R3 <> 2
    BEGIN
        RAISERROR('Integrity error: Expected target SequenceId for R3 to be exactly 2, found %d.', 16, 1, @SeqId_R3);
    END;

    IF NOT EXISTS (
        SELECT 1 
        FROM SequenceMaster seq WITH (TABLOCKX, HOLDLOCK)
        JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId
        WHERE seq.SequenceId = @SeqId_R3 AND r.ProjectId = @ProjectId AND r.ReelName = 'R3'
    )
        RAISERROR('Validation error: Resolved SequenceId %d does not belong to Reel R3 in ProjectId 1.', 16, 1, @SeqId_R3);

    -- 2.6 Strict Verification: Each sequence lookup resolves to exactly one unique SequenceId
    IF (@SeqId_R2 IS NULL OR @SeqId_R3 IS NULL OR @SeqId_R4 IS NULL)
    BEGIN
        RAISERROR('Sequence resolution error: One or more target SequenceIDs are NULL. Aborting.', 16, 1);
    END;

    -- Verify that all 4 target SequenceIDs (R1=1, R2, R3=2, R4) are mutually unique
    DECLARE @DistinctSeqCount INT;
    SELECT @DistinctSeqCount = COUNT(DISTINCT SeqId)
    FROM (VALUES (CAST(1 AS BIGINT)), (@SeqId_R2), (@SeqId_R3), (@SeqId_R4)) AS TargetSeqs(SeqId);

    IF @DistinctSeqCount <> 4
    BEGIN
        RAISERROR('Integrity error: Target SequenceIDs are not mutually unique. Expected 4 distinct sequence IDs (R1=1, R2=%d, R3=%d, R4=%d).', 16, 1, @SeqId_R2, @SeqId_R3, @SeqId_R4);
    END;

    -- 2.7 Assign TargetSequenceId into Truth Mapping Table
    UPDATE @ExpectedMapping SET TargetSequenceId = 1 WHERE Episode = 'R1';
    UPDATE @ExpectedMapping SET TargetSequenceId = @SeqId_R2 WHERE Episode = 'R2';
    UPDATE @ExpectedMapping SET TargetSequenceId = @SeqId_R3 WHERE Episode = 'R3';
    UPDATE @ExpectedMapping SET TargetSequenceId = @SeqId_R4 WHERE Episode = 'R4';

    IF EXISTS (SELECT 1 FROM @ExpectedMapping WHERE TargetSequenceId IS NULL)
    BEGIN
        RAISERROR('Integrity error: One or more approved shots lack a TargetSequenceId.', 16, 1);
    END;

    PRINT '===================================================================';
    PRINT 'STAGE 3: DETERMINISTIC SHOTMASTER REALIGNMENT (EXACTLY 28 UPDATES)...';
    PRINT '===================================================================';

    -- 3.1 Relink exactly 21 R2 shots (deterministic join on validated truth table under exclusive lock)
    DECLARE @R2_Updated INT;
    UPDATE s
    SET s.SequenceId = m.TargetSequenceId
    FROM ShotMaster s WITH (TABLOCKX, HOLDLOCK)
    INNER JOIN @ExpectedMapping m 
        ON s.ShotId = m.ShotId 
       AND s.ShotCode = m.ShotCode
    WHERE m.Episode = 'R2'
      AND s.SequenceId = 1;

    SET @R2_Updated = @@ROWCOUNT;
    IF @R2_Updated <> 21
    BEGIN
        RAISERROR('Update count mismatch: Expected exactly 21 R2 shots updated, got %d.', 16, 1, @R2_Updated);
    END;
    PRINT 'Relinked 21 R2 shots to SequenceId ' + CAST(@SeqId_R2 AS VARCHAR(10));

    -- 3.2 Relink exactly 6 mislinked R3 shots
    DECLARE @R3_Updated INT;
    UPDATE s
    SET s.SequenceId = m.TargetSequenceId
    FROM ShotMaster s WITH (TABLOCKX, HOLDLOCK)
    INNER JOIN @ExpectedMapping m 
        ON s.ShotId = m.ShotId 
       AND s.ShotCode = m.ShotCode
    WHERE m.Episode = 'R3'
      AND m.ShotId IN (23, 24, 25, 27, 28, 29)
      AND s.SequenceId = 1;

    SET @R3_Updated = @@ROWCOUNT;
    IF @R3_Updated <> 6
    BEGIN
        RAISERROR('Update count mismatch: Expected exactly 6 R3 shots updated, got %d.', 16, 1, @R3_Updated);
    END;
    PRINT 'Relinked 6 R3 shots to SequenceId ' + CAST(@SeqId_R3 AS VARCHAR(10));

    -- 3.3 Relink exactly 1 R4 shot
    DECLARE @R4_Updated INT;
    UPDATE s
    SET s.SequenceId = m.TargetSequenceId
    FROM ShotMaster s WITH (TABLOCKX, HOLDLOCK)
    INNER JOIN @ExpectedMapping m 
        ON s.ShotId = m.ShotId 
       AND s.ShotCode = m.ShotCode
    WHERE m.Episode = 'R4'
      AND m.ShotId = 31
      AND s.SequenceId = 1;

    SET @R4_Updated = @@ROWCOUNT;
    IF @R4_Updated <> 1
    BEGIN
        RAISERROR('Update count mismatch: Expected exactly 1 R4 shot updated, got %d.', 16, 1, @R4_Updated);
    END;
    PRINT 'Relinked 1 R4 shot to SequenceId ' + CAST(@SeqId_R4 AS VARCHAR(10));

    -- 3.4 Confirm Total Update Count is Exactly 28
    DECLARE @TotalUpdated INT = @R2_Updated + @R3_Updated + @R4_Updated;
    IF @TotalUpdated <> 28
    BEGIN
        RAISERROR('Integrity error: Total updated shots must be exactly 28, found %d.', 16, 1, @TotalUpdated);
    END;
    PRINT 'Total update assertion PASSED: Exactly 28 shots updated across Batch 62.';

    PRINT '===================================================================';
    PRINT 'STAGE 4: PROGRAMMATIC POST-REPAIR ROW-BY-ROW ASSERTIONS...';
    PRINT '===================================================================';

    -- 4.1 Validate EVERY ONE of the 31 ShotIDs individually against its exact expected Episode and target Reel
    IF EXISTS (
        SELECT s.ShotId, s.ShotCode, r.ReelName AS ActualReel, m.Episode AS ExpectedEpisode, s.SequenceId AS ActualSeq, m.TargetSequenceId AS ExpectedSeq
        FROM ShotMaster s WITH (TABLOCKX, HOLDLOCK)
        JOIN SequenceMaster seq WITH (TABLOCKX, HOLDLOCK) ON s.SequenceId = seq.SequenceId
        JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId
        JOIN @ExpectedMapping m ON s.ShotId = m.ShotId
        WHERE r.ProjectId <> @ProjectId
           OR r.ReelName <> m.Episode
           OR s.SequenceId <> m.TargetSequenceId
           OR s.ShotCode <> m.ShotCode
    )
    BEGIN
        RAISERROR('Post-repair validation failed: One or more of the 31 ShotIDs does not match its exact expected Episode and target Reel.', 16, 1);
    END;

    -- 4.2 Validate that exactly 31 shots match the row-by-row mapping
    DECLARE @IndividualMatchCount INT;
    SELECT @IndividualMatchCount = COUNT(*) 
    FROM ShotMaster s WITH (TABLOCKX, HOLDLOCK)
    JOIN SequenceMaster seq WITH (TABLOCKX, HOLDLOCK) ON s.SequenceId = seq.SequenceId
    JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId
    JOIN @ExpectedMapping m ON s.ShotId = m.ShotId
    WHERE r.ProjectId = @ProjectId
      AND r.ReelName = m.Episode
      AND s.SequenceId = m.TargetSequenceId
      AND s.ShotCode = m.ShotCode;

    IF @IndividualMatchCount <> 31
    BEGIN
        RAISERROR('Post-repair validation failed: Expected exactly 31 row-by-row verified shots, got %d.', 16, 1, @IndividualMatchCount);
    END;
    PRINT 'Row-by-row verification PASSED: All 31 shots individually verified against expected Episode and Reel.';

    -- 4.3 Validate that untargeted Batch 62 shots remained untouched
    IF (SELECT SequenceId FROM ShotMaster WITH (TABLOCKX, HOLDLOCK) WHERE ShotId = 1) <> 1
        RAISERROR('Post-repair assertion failed: Shot 1 was modified.', 16, 1);
    IF (SELECT SequenceId FROM ShotMaster WITH (TABLOCKX, HOLDLOCK) WHERE ShotId = 26) <> 2
        RAISERROR('Post-repair assertion failed: Shot 26 was modified.', 16, 1);
    IF (SELECT SequenceId FROM ShotMaster WITH (TABLOCKX, HOLDLOCK) WHERE ShotId = 30) <> 2
        RAISERROR('Post-repair assertion failed: Shot 30 was modified.', 16, 1);

    -- 4.4 Multi-Column Protection: Validate that Batch 10074 records (ShotIds 32-37) remained 100% untouched
    IF EXISTS (
        SELECT s.ShotId
        FROM ShotMaster s WITH (TABLOCKX, HOLDLOCK)
        JOIN @ExpectedBatch10074 b ON s.ShotId = b.ShotId
        WHERE s.SequenceId <> b.SequenceId
           OR s.ShotCode <> b.ShotCode
           OR ISNULL(s.FrameStart, -1) <> ISNULL(b.FrameStart, -1)
           OR ISNULL(s.FrameEnd, -1) <> ISNULL(b.FrameEnd, -1)
           OR ISNULL(s.Duration, -1) <> ISNULL(b.Duration, -1)
    )
    BEGIN
        RAISERROR('Post-repair assertion failed: Batch 10074 records (ShotIds 32-37) were modified across core attributes.', 16, 1);
    END;
    PRINT 'Untouched checks PASSED: Batch 62 untouched shots (1, 26, 30) and Batch 10074 shots (32-37) 100% preserved.';

    -- 4.5 Validate exact aggregate counts per Reel for Batch 62
    DECLARE @PostR1Count INT, @PostR2Count INT, @PostR3Count INT, @PostR4Count INT;

    SELECT @PostR1Count = COUNT(*) 
    FROM ShotMaster s WITH (TABLOCKX, HOLDLOCK)
    JOIN SequenceMaster seq WITH (TABLOCKX, HOLDLOCK) ON s.SequenceId = seq.SequenceId 
    JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId 
    WHERE r.ProjectId = @ProjectId AND r.ReelName = 'R1' AND s.ShotId BETWEEN 1 AND 31;

    SELECT @PostR2Count = COUNT(*) 
    FROM ShotMaster s WITH (TABLOCKX, HOLDLOCK)
    JOIN SequenceMaster seq WITH (TABLOCKX, HOLDLOCK) ON s.SequenceId = seq.SequenceId 
    JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId 
    WHERE r.ProjectId = @ProjectId AND r.ReelName = 'R2' AND s.ShotId BETWEEN 1 AND 31;

    SELECT @PostR3Count = COUNT(*) 
    FROM ShotMaster s WITH (TABLOCKX, HOLDLOCK)
    JOIN SequenceMaster seq WITH (TABLOCKX, HOLDLOCK) ON s.SequenceId = seq.SequenceId 
    JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId 
    WHERE r.ProjectId = @ProjectId AND r.ReelName = 'R3' AND s.ShotId BETWEEN 1 AND 31;

    SELECT @PostR4Count = COUNT(*) 
    FROM ShotMaster s WITH (TABLOCKX, HOLDLOCK)
    JOIN SequenceMaster seq WITH (TABLOCKX, HOLDLOCK) ON s.SequenceId = seq.SequenceId 
    JOIN ReelMaster r WITH (TABLOCKX, HOLDLOCK) ON seq.ReelId = r.ReelId 
    WHERE r.ProjectId = @ProjectId AND r.ReelName = 'R4' AND s.ShotId BETWEEN 1 AND 31;

    IF (@PostR1Count <> 1 OR @PostR2Count <> 21 OR @PostR3Count <> 8 OR @PostR4Count <> 1)
    BEGIN
        RAISERROR('Post-repair validation FAILED. Expected counts: R1=1, R2=21, R3=8, R4=1. Actual: R1=%d, R2=%d, R3=%d, R4=%d. Rolling back.', 16, 1, @PostR1Count, @PostR2Count, @PostR3Count, @PostR4Count);
    END;

    PRINT 'Post-repair aggregate assertions PASSED: R1=1, R2=21, R3=8, R4=1.';
    PRINT 'All foreign key, primary key, and scope boundaries strictly preserved.';

    -- Commit transaction ONLY after every single assertion has passed
    COMMIT TRANSACTION;
    PRINT '===================================================================';
    PRINT 'FMK BATCH 62 HIERARCHY REPAIR COMMITTED SUCCESSFULLY.';
    PRINT '===================================================================';

END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0
    BEGIN
        ROLLBACK TRANSACTION;
        PRINT 'TRANSACTION ROLLED BACK DUE TO ERROR.';
    END;
    DECLARE @ErrMsg NVARCHAR(4000) = ERROR_MESSAGE();
    RAISERROR(@ErrMsg, 16, 1);
END CATCH;
