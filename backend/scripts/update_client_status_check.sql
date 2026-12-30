/*
  Idempotent Constraint Update: Expand ShotClientSubmission.ClientStatus allowed workflow statuses
  without duplicating status columns or altering existing submission/audit records.
*/

SET NOCOUNT ON;
GO

IF OBJECT_ID('dbo.ShotClientSubmission', 'U') IS NOT NULL
BEGIN
  IF EXISTS (
    SELECT 1
    FROM sys.check_constraints
    WHERE name = 'CK_ShotClientSubmission_ClientStatus'
      AND parent_object_id = OBJECT_ID('dbo.ShotClientSubmission')
  )
  BEGIN
    ALTER TABLE dbo.ShotClientSubmission DROP CONSTRAINT CK_ShotClientSubmission_ClientStatus;
  END

  ALTER TABLE dbo.ShotClientSubmission
    ADD CONSTRAINT CK_ShotClientSubmission_ClientStatus
    CHECK (ClientStatus IN (
      'SENT',
      'REVIEW_PENDING',
      'ARTIST_RESUBMITTED',
      'LEAD_ACCEPTED',
      'APPROVED',
      'CLIENT_REVISION'
    ));
END
GO
