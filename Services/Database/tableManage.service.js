"use strict";

const Config = require("../../Utils/Config");
const { getPlaceholderEmail } = require("../../Utils/GetPlaceholderEmail");
const { sqlQuery, driverQueueHistoryDdl } = require("../../Database/Database");
const companyStatusDdl = require("../../Database/schema/20_company_status");
const otpIssuanceThrottleDdl = require("../../Database/schema/23_otp_issuance_throttle");
const companyFinanceDdl = require("../../Database/schema/25_company_finance");
const companyBalancePostingDdl = require("../../Database/schema/26_company_balance_posting");
const companyCommissionDdl = require("../../Database/schema/27_company_commission_rates");
const taxRateDdl = require("../../Database/schema/28_tax_rates");
const companyFinanceExtensionsDdl = require("../../Database/schema/29_company_finance_extensions");
const companyVehicleLocationDdl = require("../../Database/schema/31_company_vehicle_location");
const { historyTablesDdl } = require("../../Database/HistoryTables");
const { pool, config: dbConfig } = require("../../Middleware/Database.config");
const {
  assertDatabaseWritesAllowed,
} = require("../../Middleware/DatabaseWriteGuard");
const { currentDate } = require("../../Utils/CurrentDate");
const AppError = require("../../Utils/AppError");
const logger = require("../../Utils/logger");
const mysql = require("mysql2/promise");
const { v4: uuidv4 } = require("uuid");
const {
  statusList,
  companyStatusList,
  roleList,

  listOfVehicleStatusTypes,

  companyRoleList,
  journeyStatusMap,
  activeJourneyStatuses,
} = require("../../Utils/ListOfSeedData");

const {
  ensureSeededVehicleStatusType,
} = require("../VehicleStatusType.service");

const {
  createUserSystem,
  ensureCredentialForUser,
} = require("../User.service");

const { createStatus } = require("../Status.service");
const { createRole } = require("../Role.service");
const { createRole: createCompanyRole } = require("../CompanyRole.service");
const {
  ensureStableCompanyStatusIds,
} = require("./companyStatusIdMigration.service");

const seedCompanyStatuses = async (connection, userUniqueId) => {
  await ensureStableCompanyStatusIds(connection, userUniqueId);
  for (const status of companyStatusList) {
    await connection.query(
      `INSERT INTO CompanyStatuses
         (statusId, statusUniqueId, statusName, statusDescription,
          statusCreatedBy, statusCreatedAt)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         statusName = VALUES(statusName),
         statusDescription = VALUES(statusDescription),
         statusDeletedAt = NULL,
         statusDeletedBy = NULL`,
      [
        status.statusId,
        status.statusUniqueId,
        status.statusName,
        status.statusDescription,
        userUniqueId,
        status.statusCreatedAt || currentDate(),
      ],
    );
  }
};

/**
 * Idempotently enforce the BATCH-canonical queue reference model.
 *
 * queueOrganizationUniqueId lives ONLY on ShipperRequestBatch (DRY) and is
 * inherited by ShipperRequest rows via batch join. The legacy per-row
 * ShipperRequest.queueOrganizationUniqueId column/index/FK no longer exists.
 *
 * The batch column lives in the ShipperRequestBatch CREATE TABLE (fresh DBs get
 * it for free), but an existing database created before that change may lack
 * it, its index, or its FK — so run after the schema inside createTable() and
 * apply only the missing pieces, checked via information_schema. Also safely
 * drops any leftover legacy ShipperRequest queue column/index/FK.
 */
const ensureQueueOrgReferences = async (connection) => {
  const dbName = dbConfig.database;

  // 1. Batch column (canonical). ADD if missing (idempotent).
  const [batchCol] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'ShipperRequestBatch' AND column_name = 'queueOrganizationUniqueId'`,
    [dbName],
  );
  if (batchCol[0].cnt === 0) {
    await connection.query(
      `ALTER TABLE ShipperRequestBatch
       ADD COLUMN queueOrganizationUniqueId VARCHAR(36) NULL DEFAULT NULL`,
    );
    logger.info(
      "Migration: added ShipperRequestBatch.queueOrganizationUniqueId column",
    );
  }

  // 2. Batch index on the canonical column.
  const [idxRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'ShipperRequestBatch' AND index_name = 'idx_batch_queue_org'`,
    [dbName],
  );
  if (idxRows[0].cnt === 0) {
    await connection.query(
      `ALTER TABLE ShipperRequestBatch
       ADD INDEX idx_batch_queue_org (queueOrganizationUniqueId)`,
    );
    logger.info("Migration: added index idx_batch_queue_org");
  }

  // 3. Batch FK -> QueueOrganization on the canonical column.
  const [fkRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.referential_constraints
     WHERE constraint_schema = ? AND constraint_name = 'fk_ShipperRequestBatch_queueOrganizationUniqueId'`,
    [dbName],
  );
  if (fkRows[0].cnt === 0) {
    await connection.query(
      `ALTER TABLE ShipperRequestBatch
       ADD CONSTRAINT fk_ShipperRequestBatch_queueOrganizationUniqueId
       FOREIGN KEY (queueOrganizationUniqueId) REFERENCES QueueOrganization(queueOrganizationUniqueId)`,
    );
    logger.info(
      "Migration: added FK fk_ShipperRequestBatch_queueOrganizationUniqueId",
    );
  }

  // 4. Drop any leftover legacy ShipperRequest queue reference, in dependency
  //    order (FK -> index -> column), so the old model can never resurface.
  const [srFk] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.referential_constraints
     WHERE constraint_schema = ? AND constraint_name = 'fk_shipperRequest_queueOrg'`,
    [dbName],
  );
  if (srFk[0].cnt > 0) {
    await connection.query(
      `ALTER TABLE ShipperRequest DROP FOREIGN KEY fk_shipperRequest_queueOrg`,
    );
    logger.info(
      "Migration: dropped legacy ShipperRequest FK fk_shipperRequest_queueOrg",
    );
  }
  const [srIdx] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'ShipperRequest' AND index_name = 'idx_shipperRequest_queueOrg'`,
    [dbName],
  );
  if (srIdx[0].cnt > 0) {
    await connection.query(
      `ALTER TABLE ShipperRequest DROP INDEX idx_shipperRequest_queueOrg`,
    );
    logger.info(
      "Migration: dropped legacy ShipperRequest index idx_shipperRequest_queueOrg",
    );
  }
  const [srCol] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'ShipperRequest' AND column_name = 'queueOrganizationUniqueId'`,
    [dbName],
  );
  if (srCol[0].cnt > 0) {
    await connection.query(
      `ALTER TABLE ShipperRequest DROP COLUMN queueOrganizationUniqueId`,
    );
    logger.info(
      "Migration: dropped legacy ShipperRequest.queueOrganizationUniqueId column",
    );
  }
};

/**
 * Idempotently add the batch-creator audit columns to ShipperRequestBatch.
 *
 * batchCreatedBy / batchCreatedByRoleId record WHO created the batch at insert
 * time (shipper, admin, company admin, or queue staff) — AUDIT metadata only.
 * Scoping of what a queue-staff member may SEE is by org membership
 * (QueueOrganizationMembership), never by this column. Existing rows keep the
 * columns NULL (legacy); new batches get them from the create flow.
 */
const ensureBatchCreatedByColumn = async (connection) => {
  const dbName = dbConfig.database;

  const addColumnIfMissing = async (columnName, definition) => {
    const [col] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM information_schema.columns
       WHERE table_schema = ? AND table_name = 'ShipperRequestBatch' AND column_name = ?`,
      [dbName, columnName],
    );
    if (col[0].cnt === 0) {
      await connection.query(
        `ALTER TABLE ShipperRequestBatch ADD COLUMN ${definition}`,
      );
      logger.info(`Migration: added ShipperRequestBatch.${columnName} column`);
    }
  };

  await addColumnIfMissing(
    "batchCreatedBy",
    "batchCreatedBy VARCHAR(36) NULL DEFAULT NULL",
  );
  await addColumnIfMissing(
    "batchCreatedByRoleId",
    "batchCreatedByRoleId INT NULL DEFAULT NULL",
  );

  // Index on the creator column for optional lookup/filtering.
  const [idxRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'ShipperRequestBatch' AND index_name = 'idx_batch_created_by'`,
    [dbName],
  );
  if (idxRows[0].cnt === 0) {
    await connection.query(
      `ALTER TABLE ShipperRequestBatch ADD INDEX idx_batch_created_by (batchCreatedBy)`,
    );
    logger.info("Migration: added index idx_batch_created_by");
  }

  // FK -> Users (creator). Users already exists, so this is safe inline.
  const [userFk] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.referential_constraints
     WHERE constraint_schema = ? AND constraint_name = 'fk_ShipperRequestBatch_batchCreatedBy'`,
    [dbName],
  );
  if (userFk[0].cnt === 0) {
    await connection.query(
      `ALTER TABLE ShipperRequestBatch
       ADD CONSTRAINT fk_ShipperRequestBatch_batchCreatedBy
       FOREIGN KEY (batchCreatedBy) REFERENCES Users(userUniqueId)`,
    );
    logger.info("Migration: added FK fk_ShipperRequestBatch_batchCreatedBy");
  }

  // FK -> Roles. Roles exists too and is stable.
  const [roleFk] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.referential_constraints
     WHERE constraint_schema = ? AND constraint_name = 'fk_ShipperRequestBatch_batchCreatedByRoleId'`,
    [dbName],
  );
  if (roleFk[0].cnt === 0) {
    await connection.query(
      `ALTER TABLE ShipperRequestBatch
       ADD CONSTRAINT fk_ShipperRequestBatch_batchCreatedByRoleId
       FOREIGN KEY (batchCreatedByRoleId) REFERENCES Roles(roleId)`,
    );
    logger.info(
      "Migration: added FK fk_ShipperRequestBatch_batchCreatedByRoleId",
    );
  }
};

/**
 * Idempotently add the per-status reason column to VehicleStatus and its
 * snapshot history table. CREATE TABLE IF NOT EXISTS only helps fresh DBs, so
 * existing deployments need this ALTER. The column explains WHY a vehicle
 * entered a status; the meaning of the status itself lives in
 * VehicleStatusTypes.VehicleStatusTypeDescription.
 */
const ensureVehicleStatusDescriptionColumn = async (connection) => {
  const dbName = dbConfig.database;

  for (const tableName of ["VehicleStatus", "VehicleStatusHistory"]) {
    const [col] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM information_schema.columns
       WHERE table_schema = ? AND table_name = ? AND column_name = 'statusDescription'`,
      [dbName, tableName],
    );
    if (col[0].cnt === 0) {
      await connection.query(
        `ALTER TABLE \`${tableName}\`
         ADD COLUMN statusDescription VARCHAR(255) NULL AFTER statusEndDate`,
      );
      logger.info(`Migration: added ${tableName}.statusDescription column`);
    }
  }
};

/**
 * `assignmentStatus` was overloaded: it meant a driver↔vehicle link on
 * VehicleDriver and fleet-pool availability on CompanyVehicle. Rename the
 * physical columns to the unambiguous names used by the API now:
 *   VehicleDriver(.History).assignmentStatus  -> driverLinkStatus
 *   CompanyVehicle(.History).assignmentStatus -> fleetAvailabilityStatus
 *
 * Existing deployments get an idempotent CHANGE COLUMN; fresh DBs already get
 * the new names from Database/schema/*.js. Nothing here changes the stored
 * values, so no data backfill is required.
 */
const ensureAssignmentStatusColumnRenames = async (connection) => {
  const dbName = dbConfig.database;
  const renames = [
    ["VehicleDriver", "driverLinkStatus"],
    ["VehicleDriverHistory", "driverLinkStatus"],
    ["CompanyVehicle", "fleetAvailabilityStatus"],
    ["CompanyVehicleHistory", "fleetAvailabilityStatus"],
  ];

  for (const [tableName, canonicalName] of renames) {
    const [cols] = await connection.query(
      `SELECT column_name AS columnName
       FROM information_schema.columns
       WHERE table_schema = ? AND table_name = ?
         AND column_name IN ('assignmentStatus', ?)`,
      [dbName, tableName, canonicalName],
    );
    const names = new Set(cols.map((row) => row.columnName));

    if (names.has(canonicalName)) continue;

    if (names.has("assignmentStatus")) {
      await connection.query(
        `ALTER TABLE \`${tableName}\`
         CHANGE COLUMN \`assignmentStatus\` \`${canonicalName}\`
         ENUM('active','inactive') NOT NULL DEFAULT 'active'`,
      );
      logger.info(
        `Migration: renamed ${tableName}.assignmentStatus -> ${canonicalName}`,
      );
      continue;
    }

    // Defensive convergence: a table should never be missing both, but create
    // the canonical column so a partially built DB still boots.
    await connection.query(
      `ALTER TABLE \`${tableName}\`
       ADD COLUMN \`${canonicalName}\`
       ENUM('active','inactive') NOT NULL DEFAULT 'active'`,
    );
    logger.info(
      `Migration: added missing ${tableName}.${canonicalName} column`,
    );
  }
};

/**
 * Add CompanyVehicle(.History) approval columns on existing deployments.
 * Existing rows default to 'approved' so approved fleet members stay intact;
 * driver-initiated company requests explicitly insert 'pending'.
 */
const ensureCompanyVehicleApprovalColumns = async (connection) => {
  const dbName = dbConfig.database;
  const cols = [
    [
      "approvalStatus",
      "ENUM('pending','approved','rejected') NOT NULL DEFAULT 'approved' AFTER fleetAvailabilityStatus",
    ],
    ["approvalReason", "VARCHAR(500) NULL AFTER approvalStatus"],
    ["approvedBy", "VARCHAR(36) NULL AFTER approvalReason"],
    ["approvedAt", "DATETIME NULL AFTER approvedBy"],
  ];

  for (const tableName of ["CompanyVehicle", "CompanyVehicleHistory"]) {
    const [tableRows] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM information_schema.tables
       WHERE table_schema = ? AND table_name = ?`,
      [dbName, tableName],
    );
    if (Number(tableRows[0].cnt) === 0) continue;

    for (const [colName, ddl] of cols) {
      const [colRows] = await connection.query(
        `SELECT COUNT(*) AS cnt FROM information_schema.columns
         WHERE table_schema = ? AND table_name = ? AND column_name = ?`,
        [dbName, tableName, colName],
      );
      if (Number(colRows[0].cnt) === 0) {
        await connection.query(
          `ALTER TABLE \`${tableName}\` ADD COLUMN \`${colName}\` ${ddl}`,
        );
        logger.info(`Migration: added ${tableName}.${colName} column`);
      }
    }
  }

  const [idxRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'CompanyVehicle'
       AND index_name = 'idx_companyVehicle_approvalStatus'`,
    [dbName],
  );
  if (Number(idxRows[0].cnt) === 0) {
    await connection.query(
      `ALTER TABLE CompanyVehicle
       ADD INDEX idx_companyVehicle_approvalStatus (companyUniqueId, approvalStatus)`,
    );
    logger.info("Migration: added CompanyVehicle.idx_companyVehicle_approvalStatus");
  }
};

/**
 * Move VehicleOwnership from a Users-only owner to a polymorphic owner.
 *
 * - `userUniqueId` is renamed to `ownerUniqueId`.
 * - The Users FK is dropped because the owner may now be a
 *   TransportCompany.companyUniqueId.
 * - `roleId` becomes the owner-type discriminator:
 *   2 = driver, 4 = vehicle owner (other individual), 8 = company.
 * - Existing driver owners are promoted from 4 to 2.
 * - Company fleet members that have no active ownership get a company
 *   ownership row backfilled (roleId 8).
 *
 * Idempotent: every step checks information_schema first. Fresh databases get
 * the final shape from Database/schema/07_vehicles_drivers.js.
 */
const ensureVehicleOwnershipOwnerModel = async (connection) => {
  const dbName = dbConfig.database;

  const [tableRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.tables
     WHERE table_schema = ? AND table_name = 'VehicleOwnership'`,
    [dbName],
  );
  if (Number(tableRows[0].cnt) === 0) return;

  // 1. Drop the Users FK on the old owner column, if it still exists.
  const [fkRows] = await connection.query(
    `SELECT constraint_name AS constraintName
     FROM information_schema.key_column_usage
     WHERE table_schema = ? AND table_name = 'VehicleOwnership'
       AND column_name = 'userUniqueId'
       AND referenced_table_name = 'Users'`,
    [dbName],
  );
  for (const row of fkRows) {
    await connection.query(
      `ALTER TABLE VehicleOwnership DROP FOREIGN KEY \`${row.constraintName}\``,
    );
    logger.info(
      `Migration: dropped VehicleOwnership.userUniqueId FK ${row.constraintName}`,
    );
  }

  // 2. Rename userUniqueId -> ownerUniqueId.
  const [colRows] = await connection.query(
    `SELECT column_name AS columnName
     FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'VehicleOwnership'
       AND column_name IN ('userUniqueId', 'ownerUniqueId')`,
    [dbName],
  );
  const columns = new Set(colRows.map((row) => row.columnName));
  if (columns.has("userUniqueId") && !columns.has("ownerUniqueId")) {
    await connection.query(
      `ALTER TABLE VehicleOwnership
       CHANGE COLUMN \`userUniqueId\` \`ownerUniqueId\` VARCHAR(36) NULL`,
    );
    logger.info(
      "Migration: renamed VehicleOwnership.userUniqueId -> ownerUniqueId",
    );
  } else if (!columns.has("ownerUniqueId")) {
    await connection.query(
      `ALTER TABLE VehicleOwnership
       ADD COLUMN \`ownerUniqueId\` VARCHAR(36) NULL`,
    );
    logger.info("Migration: added VehicleOwnership.ownerUniqueId column");
  }

  // 3. Owner lookup index.
  const [indexRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'VehicleOwnership'
       AND index_name = 'idx_vehicleOwnership_owner'`,
    [dbName],
  );
  if (Number(indexRows[0].cnt) === 0) {
    await connection.query(
      `ALTER TABLE VehicleOwnership
       ADD INDEX idx_vehicleOwnership_owner (ownerUniqueId, roleId)`,
    );
    logger.info(
      "Migration: added VehicleOwnership.idx_vehicleOwnership_owner index",
    );
  }

  // 4. Classify existing driver owners as roleId 2 (they were all roleId 4).
  const [reclassify] = await connection.query(
    `UPDATE VehicleOwnership vo
     JOIN UserRole ur
       ON ur.userUniqueId = vo.ownerUniqueId
      AND ur.roleId = 2
      AND ur.userRoleDeletedAt IS NULL
     SET vo.roleId = 2
     WHERE vo.roleId = 4`,
  );
  if (reclassify.affectedRows > 0) {
    logger.info(
      `Migration: reclassified ${reclassify.affectedRows} VehicleOwnership rows as driver ownership`,
    );
  }

  // 5. Backfill company ownership for active fleet links with no active owner.
  const [backfill] = await connection.query(
    `INSERT INTO VehicleOwnership (
       ownershipUniqueId, vehicleUniqueId, ownerUniqueId, roleId,
       ownershipStartDate, ownershipEndDate,
       vehicleOwnershipCreatedBy, vehicleOwnershipCreatedAt
     )
     SELECT UUID(), cv.vehicleUniqueId, cv.companyUniqueId, 8,
            cv.assignmentStartDate, NULL,
            cv.companyVehicleCreatedBy, NOW()
     FROM CompanyVehicle cv
     WHERE cv.companyVehicleDeletedAt IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM VehicleOwnership vo
         WHERE vo.vehicleUniqueId = cv.vehicleUniqueId
           AND vo.vehicleOwnershipDeletedAt IS NULL
           AND (vo.ownershipEndDate IS NULL OR vo.ownershipEndDate > NOW())
       )`,
  );
  if (backfill.affectedRows > 0) {
    logger.info(
      `Migration: backfilled ${backfill.affectedRows} company VehicleOwnership rows`,
    );
  }

  // 6. Report ownerless rows instead of deleting them.
  const [ownerless] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM VehicleOwnership
     WHERE ownerUniqueId IS NULL AND vehicleOwnershipDeletedAt IS NULL`,
  );
  if (Number(ownerless[0].cnt) > 0) {
    logger.warn(
      `Migration: ${ownerless[0].cnt} active VehicleOwnership rows have no ownerUniqueId`,
    );
  }
};

const ensureCompanyMembershipMultiRole = async (connection) => {
  const dbName = dbConfig.database;

  // 1. Add the generated guard column if missing.
  const [colRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'CompanyMembership' AND column_name = 'activeRoleGuard'`,
    [dbName],
  );
  if (Number(colRows[0].cnt) === 0) {
    await connection.query(
      `ALTER TABLE CompanyMembership
       ADD COLUMN activeRoleGuard VARCHAR(36) GENERATED ALWAYS AS (
         IF(membershipDeletedAt IS NULL, companyRoleUniqueId, NULL)
       ) STORED`,
    );
    logger.info("Migration: added CompanyMembership.activeRoleGuard column");
  }

  // 2. Drop legacy unique key on (company, user) if present.
  const [legacyIdx] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'CompanyMembership' AND index_name = 'uq_company_user'`,
    [dbName],
  );
  if (Number(legacyIdx[0].cnt) > 0) {
    await connection.query(
      `ALTER TABLE CompanyMembership DROP INDEX uq_company_user`,
    );
    logger.info("Migration: dropped CompanyMembership.uq_company_user index");
  }

  // 3. Add new unique key on (company, user, activeRoleGuard) if missing.
  const [newIdx] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'CompanyMembership' AND index_name = 'uq_company_user_role'`,
    [dbName],
  );
  if (Number(newIdx[0].cnt) === 0) {
    await connection.query(
      `ALTER TABLE CompanyMembership ADD UNIQUE KEY uq_company_user_role (companyUniqueId, userUniqueId, activeRoleGuard)`,
    );
    logger.info("Migration: added CompanyMembership.uq_company_user_role index");
  }
};

const ensureCompanyMembershipStatusColumn = async (connection) => {
  const dbName = dbConfig.database;

  for (const tableName of ["CompanyMembership", "CompanyMembershipHistory"]) {
    const [columns] = await connection.query(
      `SELECT column_name AS columnName
       FROM information_schema.columns
       WHERE table_schema = ? AND table_name = ?
         AND column_name IN ('isActive', 'membershipStatus')`,
      [dbName, tableName],
    );
    const names = new Set(columns.map((row) => row.columnName));
    const hasLegacyColumn = names.has("isActive");
    const hasStatusColumn = names.has("membershipStatus");

    if (hasLegacyColumn && !hasStatusColumn) {
      await connection.query(
        `ALTER TABLE \`${tableName}\`
         ADD COLUMN membershipStatus ENUM('active','inactive') NOT NULL DEFAULT 'active'`,
      );
    } else if (!hasLegacyColumn && !hasStatusColumn) {
      await connection.query(
        `ALTER TABLE \`${tableName}\`
         ADD COLUMN membershipStatus ENUM('active','inactive') NOT NULL DEFAULT 'active'`,
      );
      logger.info(`Migration: added ${tableName}.membershipStatus column`);
      continue;
    }

    if (hasLegacyColumn) {
      await connection.query(
        `UPDATE \`${tableName}\`
         SET membershipStatus = CASE WHEN isActive = 1 THEN 'active' ELSE 'inactive' END`,
      );
      await connection.query(
        `ALTER TABLE \`${tableName}\` DROP COLUMN isActive`,
      );
      logger.info(
        `Migration: replaced ${tableName}.isActive with membershipStatus`,
      );
    }
  }
};

/**
 * Idempotently drop the DriverQueue `uq_queue_vehicle_day` UNIQUE key.
 *
 * Re-check-in now RETIRES the previous same-day entry (soft-delete) and inserts
 * a brand-new row with a fresh queueUniqueId + back-of-line queueNumber, so a
 * driver can legitimately hold multiple rows per (vehicle, org, day) — only one
 * of which is live (queueDeletedAt IS NULL). The hard UNIQUE key from earlier
 * schema versions would block that. Dropping it (and adding a plain index for
 * lookups) is idempotent, so existing databases converge on next boot.
 */
const ensureDriverQueueNoUniqueVehicleDay = async (connection) => {
  const dbName = dbConfig.database;

  const [idxRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'DriverQueue' AND index_name = 'uq_queue_vehicle_day'`,
    [dbName],
  );
  if (idxRows[0].cnt > 0) {
    await connection.query(
      `ALTER TABLE DriverQueue DROP INDEX uq_queue_vehicle_day`,
    );
    logger.info(
      "Migration: dropped DriverQueue.uq_queue_vehicle_day unique index",
    );
  }

  const [coveredRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'DriverQueue' AND index_name = 'idx_queue_vehicle_org_date'`,
    [dbName],
  );
  if (coveredRows[0].cnt === 0) {
    await connection.query(
      `ALTER TABLE DriverQueue
       ADD INDEX idx_queue_vehicle_org_date (vehicleDriverUniqueId, queueOrganizationUniqueId, queueDate)`,
    );
    logger.info(
      "Migration: added DriverQueue.idx_queue_vehicle_org_date index",
    );
  }
};

/**
 * Idempotently enforce "one active request per driver" at the DB level.
 *
 * Adds a STORED generated column `activeRequestGuard` to DriverRequest that is
 * 1 while the request is active (statuses 1-5) and NULL once terminal, plus a
 * UNIQUE index on (userUniqueId, activeRequestGuard). Since NULLs never collide
 * in a unique index, a driver can NEVER hold two active requests — even when two
 * API calls (e.g. go-online + accept) race at the exact same millisecond.
 *
 * Before adding the index, any pre-existing duplicate active requests are
 * neutralised by keeping the highest-priority one per driver and cancelling the
 * rest, so the ALTER TABLE cannot fail on historical bad data.
 */
const ensureDriverActiveRequestGuard = async (connection) => {
  const dbName = dbConfig.database;

  const [idxRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'DriverRequest' AND index_name = 'uq_driver_active_request'`,
    [dbName],
  );
  if (idxRows[0].cnt > 0) {
    return; // Already enforced — nothing to do
  }

  const activeStatuses = activeJourneyStatuses.join(", ");

  // 1) Neutralise existing duplicate active requests before creating the index.
  //    Keep the highest-priority request per driver, cancel the rest.
  const [rows] = await connection.query(
    `SELECT userUniqueId, driverRequestId, journeyStatusId
     FROM DriverRequest
     WHERE journeyStatusId IN (${activeStatuses})
     ORDER BY userUniqueId,
       CASE journeyStatusId
         WHEN ${journeyStatusMap.journeyStarted} THEN 100
         WHEN ${journeyStatusMap.acceptedByShipper} THEN 90
         WHEN ${journeyStatusMap.acceptedByDriver} THEN 70
         WHEN ${journeyStatusMap.requested} THEN 60
         WHEN ${journeyStatusMap.waiting} THEN 10
         ELSE 0
       END DESC,
       driverRequestId DESC`,
  );

  const seen = new Set();
  const toCancel = [];
  for (const row of rows) {
    if (seen.has(row.userUniqueId)) {
      toCancel.push(row.driverRequestId);
    } else {
      seen.add(row.userUniqueId);
    }
  }

  if (toCancel.length > 0) {
    const placeholders = toCancel.map(() => "?").join(", ");
    await connection.query(
      `UPDATE DriverRequest
       SET journeyStatusId = ?, driverRequestUpdatedAt = ?
       WHERE driverRequestId IN (${placeholders})`,
      [journeyStatusMap.cancelledBySystem, currentDate(), ...toCancel],
    );
    logger.info(
      `Migration: cancelled ${toCancel.length} duplicate active driver request(s)`,
    );
  }

  // 2) Add the generated guard column (if not already present).
  const [colRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'DriverRequest' AND column_name = 'activeRequestGuard'`,
    [dbName],
  );
  if (colRows[0].cnt === 0) {
    await connection.query(
      `ALTER TABLE DriverRequest
       ADD COLUMN activeRequestGuard TINYINT GENERATED ALWAYS AS (
         IF(journeyStatusId IN (${activeStatuses}), 1, NULL)
       ) STORED`,
    );
    logger.info("Migration: added DriverRequest.activeRequestGuard column");
  }

  // 3) Add the unique index enforcing one active request per driver.
  await connection.query(
    `ALTER TABLE DriverRequest
     ADD UNIQUE INDEX uq_driver_active_request (userUniqueId, activeRequestGuard)`,
  );
  logger.info("Migration: added unique index uq_driver_active_request");
};

// Enforcement columns added to DeliveryConfirmations for the POD credibility
// flow (settle hash, two signatures, declaration statement, Tier-A OTP). They
// live in the CREATE TABLE so fresh DBs get them for free, but an existing
// database created before this change lacks them — `CREATE TABLE IF NOT EXISTS`
// is a no-op there, so each missing column is ALTERed in after checking
// information_schema (same pattern as ensureQueueOrgReferences).
const DELIVERY_CONFIRMATION_COLUMNS = [
  { name: "deliveryConfirmationSignatureHash", ddl: "VARCHAR(64) NULL" },
  { name: "deliveryConfirmationPreviousHash", ddl: "VARCHAR(64) NULL" },
  { name: "deliveryConfirmationStatement", ddl: "TEXT NULL" },
  { name: "deliveryConfirmationShipperSignature", ddl: "TEXT NULL" },
  { name: "deliveryConfirmationShipperSignedAt", ddl: "DATETIME NULL" },
  { name: "deliveryConfirmationDriverSignedAt", ddl: "DATETIME NULL" },
  { name: "deliveryConfirmationOtpHash", ddl: "VARCHAR(100) NULL" },
  { name: "deliveryConfirmationOtpExpiresAt", ddl: "DATETIME NULL" },
  { name: "deliveryConfirmationOtpAttempts", ddl: "INT NOT NULL DEFAULT 0" },
  { name: "deliveryConfirmationOtpVerifiedAt", ddl: "DATETIME NULL" },
  {
    name: "deliveryConfirmationOtpRequestCount",
    ddl: "INT NOT NULL DEFAULT 0",
  },
  { name: "deliveryConfirmationOtpWindowStartAt", ddl: "DATETIME NULL" },
];

const ensureDeliveryConfirmationColumns = async (connection) => {
  const dbName = dbConfig.database;

  const [existingRows] = await connection.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'DeliveryConfirmations'`,
    [dbName],
  );
  // MySQL may return the column label as `column_name` or `COLUMN_NAME`
  // depending on the server/client — compare case-insensitively so an existing
  // table is detected correctly and ALTERs are skipped (no ER_DUP_FIELDNAME).
  const existing = new Set(
    existingRows.map((r) =>
      String(r.column_name ?? r.COLUMN_NAME ?? "").toLowerCase(),
    ),
  );

  for (const col of DELIVERY_CONFIRMATION_COLUMNS) {
    if (!existing.has(col.name.toLowerCase())) {
      await connection.query(
        `ALTER TABLE DeliveryConfirmations ADD COLUMN \`${col.name}\` ${col.ddl}`,
      );
      logger.info(`Migration: added DeliveryConfirmations.${col.name} column`);
    }
  }
};

// Who attached each POD photo (the driver, the shipper, or a shipper delegate).
// Tracking this lets the review cards show "photo added by …". Idempotent,
// case-insensitive information_schema check — same pattern as
// ensureDeliveryConfirmationColumns.
const DELIVERY_CONFIRMATION_PHOTO_ATTACHED_BY_COLUMN = {
  name: "deliveryConfirmationPhotoAttachedByUserUniqueId",
  ddl: "VARCHAR(36) NULL",
};

// Make the per-journey DeliveryConfirmations uniqueness LIVE-ONLY.
//
// The original `UNIQUE KEY uqDeliveryConfirmationJourney (journeyUniqueId)`
// binds the key on every row INCLUDING soft-deleted ones. After a confirmation
// is soft-deleted the journey can never get a fresh one — every re-create hits
// ER_DUP_ENTRY against the dead row, and the create service's idempotent
// recovery finds no live row to hand back, so it must throw 409. A delivered
// journey legitimately needs a fresh confirmation once the previous one was
// removed, so the key becomes a generated column that is NULL when the row is
// deleted (MySQL allows many NULLs in a UNIQUE index) and equals the journey id
// while the row is live (at most one live confirmation per journey, enforced by
// the DB — live duplicates are still resolved to the existing row in the
// create service, which keeps the old idempotent behavior).
const ensureDeliveryConfirmationLiveJourneyKey = async (connection) => {
  const dbName = dbConfig.database;

  const [colRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'DeliveryConfirmations' AND column_name = 'liveJourneyKey'`,
    [dbName],
  );
  if (colRows[0].cnt === 0) {
    await connection.query(
      `ALTER TABLE DeliveryConfirmations
       ADD COLUMN liveJourneyKey VARCHAR(36)
         GENERATED ALWAYS AS (IF(deliveryConfirmationDeletedAt IS NULL, journeyUniqueId, NULL)) STORED,
       ADD UNIQUE KEY uq_deliveryConfirmation_live_journey (liveJourneyKey)`,
    );
    logger.info(
      "Migration: added DeliveryConfirmations.liveJourneyKey (live-only unique) column",
    );
  }

  const [idxRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'DeliveryConfirmations' AND index_name = 'uq_deliveryConfirmation_live_journey'`,
    [dbName],
  );
  if (idxRows[0].cnt === 0) {
    await connection.query(
      `ALTER TABLE DeliveryConfirmations
       ADD UNIQUE KEY uq_deliveryConfirmation_live_journey (liveJourneyKey)`,
    );
    logger.info(
      "Migration: added DeliveryConfirmations.uq_deliveryConfirmation_live_journey index",
    );
  }

  // information_schema.statistics can report stale index metadata within the
  // same connection right after an ALTER, so read the index list via SHOW INDEX
  // (engine-backed, always fresh) for the checks below.
  const [showIdx] = await connection.query(
    `SHOW INDEX FROM DeliveryConfirmations`,
  );
  const liveIndexNames = new Set(
    showIdx.map((r) => String(r.Key_name).toLowerCase()),
  );

  // The legacy unique index backs the journeyUniqueId FK, so it cannot be
  // dropped until a plain index covers that column — otherwise MySQL rejects it
  // with ER_DROP_INDEX_FK ("needed in a foreign key constraint").
  if (!liveIndexNames.has("idx_deliveryconfirmation_journey")) {
    await connection.query(
      `ALTER TABLE DeliveryConfirmations
       ADD INDEX idx_deliveryConfirmation_journey (journeyUniqueId)`,
    );
    logger.info(
      "Migration: added DeliveryConfirmations.idx_deliveryConfirmation_journey index",
    );
  }

  if (liveIndexNames.has("uqdeliveryconfirmationjourney")) {
    await connection.query(
      `ALTER TABLE DeliveryConfirmations DROP INDEX uqDeliveryConfirmationJourney`,
    );
    logger.info(
      "Migration: dropped legacy DeliveryConfirmations.uqDeliveryConfirmationJourney index",
    );
  }
};

const ensureDeliveryConfirmationPhotoAttachedBy = async (connection) => {
  const dbName = dbConfig.database;

  const [existingRows] = await connection.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'DeliveryConfirmationPhotos'`,
    [dbName],
  );
  const existing = new Set(
    existingRows.map((r) =>
      String(r.column_name ?? r.COLUMN_NAME ?? "").toLowerCase(),
    ),
  );
  const col = DELIVERY_CONFIRMATION_PHOTO_ATTACHED_BY_COLUMN;
  if (!existing.has(col.name.toLowerCase())) {
    await connection.query(
      `ALTER TABLE DeliveryConfirmationPhotos ADD COLUMN \`${col.name}\` ${col.ddl}`,
    );
    logger.info(
      `Migration: added DeliveryConfirmationPhotos.${col.name} column`,
    );
  }
};

// Reconcile the DeliveryConfirmations Tier-A on-road signature column to its
// canonical name.
//
// The "receiver" in Tier A is actually the driver who delivers and signs on the
// road, so the column was renamed to `deliveryConfirmationDriverSignature`
// (mirroring `deliveryConfirmationDriverSignedAt`, renamed at the same time).
// Databases created before that rename still hold `deliveryConfirmationReceiverSignature`, and
// CREATE TABLE IF NOT EXISTS is a no-op there — so any query referencing the
// canonical name fails with ER_BAD_FIELD_ERROR. This idempotent migration
// renames the legacy column (preserving existing data) or adds the canonical
// one when entirely absent — same pattern as ensureCompanyBidRequestBatchColumn.
const ensureDeliveryConfirmationDriverSignatureColumn = async (connection) => {
  const dbName = dbConfig.database;

  const [existingRows] = await connection.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'DeliveryConfirmations'`,
    [dbName],
  );
  const existing = new Set(
    existingRows.map((r) =>
      String(r.column_name ?? r.COLUMN_NAME ?? "").toLowerCase(),
    ),
  );

  const hasCanonical = existing.has("deliveryconfirmationdriversignature");
  const hasLegacy = existing.has("deliveryconfirmationreceiversignature");

  if (!hasCanonical && hasLegacy) {
    await connection.query(
      `ALTER TABLE DeliveryConfirmations
       CHANGE COLUMN \`deliveryConfirmationReceiverSignature\` \`deliveryConfirmationDriverSignature\` TEXT NULL`,
    );
    logger.info(
      "Migration: renamed DeliveryConfirmations.deliveryConfirmationReceiverSignature -> deliveryConfirmationDriverSignature",
    );
  } else if (!hasCanonical && !hasLegacy) {
    await connection.query(
      `ALTER TABLE DeliveryConfirmations
       ADD COLUMN \`deliveryConfirmationDriverSignature\` TEXT NULL`,
    );
    logger.info(
      "Migration: added DeliveryConfirmations.deliveryConfirmationDriverSignature column",
    );
  }
};

// Reconcile CompanyBidRequest's batch-linkage column to the canonical name.
//
// The live schema (Database.js) and all code use `shipperRequestBatchUniqueId`,
// but databases created before that rename still hold the older column
// `shipperRequestBatchId`. Since CREATE TABLE IF NOT EXISTS is a no-op for the
// existing table, any query joining CompanyBidRequest on the canonical name
// fails with `Unknown column 'shipperRequestBatchUniqueId'`. This idempotent
// migration renames the legacy column (preserving existing data) or adds the
// canonical column if it is entirely absent — same pattern as the other
// ensure* helpers.
const ensureCompanyBidRequestBatchColumn = async (connection) => {
  const dbName = dbConfig.database;

  const [existingRows] = await connection.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'CompanyBidRequest'`,
    [dbName],
  );
  const existing = new Set(
    existingRows.map((r) =>
      String(r.column_name ?? r.COLUMN_NAME ?? "").toLowerCase(),
    ),
  );

  const hasCanonical = existing.has("shipperrequestbatchuniqueid");
  const hasLegacy = existing.has("shipperrequestbatchid");

  if (!hasCanonical && hasLegacy) {
    await connection.query(
      `ALTER TABLE CompanyBidRequest
       CHANGE COLUMN \`shipperRequestBatchId\` \`shipperRequestBatchUniqueId\` VARCHAR(36) NOT NULL`,
    );
    logger.info(
      "Migration: renamed CompanyBidRequest.shipperRequestBatchId -> shipperRequestBatchUniqueId",
    );
  } else if (!hasCanonical && !hasLegacy) {
    await connection.query(
      `ALTER TABLE CompanyBidRequest
       ADD COLUMN \`shipperRequestBatchUniqueId\` VARCHAR(36) NOT NULL`,
    );
    logger.info(
      "Migration: added CompanyBidRequest.shipperRequestBatchUniqueId column",
    );
  }
};

// Drop any legacy `shipperRequestBatchId` column left over on tables that now
// carry the canonical `shipperRequestBatchUniqueId`. The old column was NOT NULL
// with no default, so any INSERT that omitted it (e.g. company lazy ShipperRequest
// creation during bid acceptance) failed with "Field 'shipperRequestBatchId'
// doesn't have a default value". Idempotent — only drops when both conditions
// hold (legacy present AND canonical present).
const ensureNoLegacyShipperRequestBatchId = async (connection) => {
  const dbName = dbConfig.database;

  const [rows] = await connection.query(
    `SELECT TABLE_NAME FROM information_schema.COLUMNS
     WHERE table_schema = ? AND table_name = 'ShipperRequest'
       AND column_name = 'shipperRequestBatchId'`,
    [dbName],
  );
  if (rows.length === 0) return;

  const [canonicalRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.COLUMNS
     WHERE table_schema = ? AND table_name = 'ShipperRequest'
       AND column_name = 'shipperRequestBatchUniqueId'`,
    [dbName],
  );
  if (canonicalRows[0].cnt === 0) return;

  await connection.query(
    `ALTER TABLE ShipperRequest DROP COLUMN \`shipperRequestBatchId\``,
  );
  logger.info(
    "Migration: dropped legacy ShipperRequest.shipperRequestBatchId column",
  );
};

// Reconcile ENUM columns (derived from Database.js) so the live DB's allowed
// value set is never narrower than the schema's. When an old DB lacks a value
// the code now writes (e.g. decisionBy='company', bidStatus='completed') MySQL
// rejects it with "Data truncated for column 'x'". Idempotent ALTER only when a
// schema value is missing from the live enum.
const SCHEMA_ENUM_COLUMNS = {
  "JourneyDecisions.decisionBy": {
    values: ["shipper", "driver", "admin", "queue", "company"],
    modifier: "NOT NULL",
  },
  "CompanyBidRequest.bidStatus": {
    values: [
      "submitted",
      "accepted_by_shipper",
      "rejected_by_shipper",
      "cancelled_by_company",
      "expired",
      "completed",
    ],
    modifier: "NOT NULL DEFAULT 'submitted'",
  },
  "companyIncomeCommission.jobSource": {
    values: ["COMPANY_ASSIGNED", "SUPPORTER_DIRECT", "OTHERS"],
    modifier: "NOT NULL",
  },
};

const parseLiveEnum = (columnType) => {
  const matches = String(columnType || "").match(/'([^']*)'/g);
  return matches ? matches.map((m) => m.slice(1, -1)) : [];
};

const ensureSchemaEnums = async (connection) => {
  const dbName = dbConfig.database;

  for (const [key, columnSpec] of Object.entries(SCHEMA_ENUM_COLUMNS)) {
    const { values, modifier = "" } = columnSpec;
    const [tableName, columnName] = key.split(".");
    const [rows] = await connection.query(
      `SELECT COLUMN_TYPE FROM information_schema.columns
       WHERE table_schema = ? AND table_name = ? AND column_name = ?`,
      [dbName, tableName, columnName],
    );
    if (rows.length === 0) continue;

    const liveValues = parseLiveEnum(rows[0].COLUMN_TYPE);
    const missing = values.filter((v) => !liveValues.includes(v));
    if (missing.length === 0) continue;

    // Keep the schema's canonical ordering and append any extras already live.
    const merged = [
      ...values,
      ...liveValues.filter((v) => !values.includes(v)),
    ];
    const enumList = merged.map((v) => `'${v}'`).join(",");
    await connection.query(
      `ALTER TABLE \`${tableName}\` MODIFY COLUMN \`${columnName}\` ENUM(${enumList}) ${modifier}`.trim(),
    );
    logger.info(
      `Migration: widened ${tableName}.${columnName} enum (added: ${missing.join(", ")})`,
    );
  }
};

/**
 * Idempotently convert DriverQueue.status from the legacy string ENUM
 * ('waiting','requested','agreed','notagreed','removed') to an INT holding a
 * journeyStatusMap id, so the whole project speaks ONE status vocabulary.
 *
 * Remap (legacy → journeyStatusMap id):
 *   waiting  → 1 (journeyStatusMap.waiting)
 *   requested→ 2 (journeyStatusMap.requested)
 *   agreed   → 3 (journeyStatusMap.acceptedByDriver)
 *   notagreed→ 18 (journeyStatusMap.rejectedByDriver — cancelled_before_accept)
 *   removed  → 9 (journeyCompleted) when a linked Journey actually completed,
 *              else 12 (cancelledByDriver — checkout/leave default).
 *            11/13/16 contexts are only knowable from DriverQueueHistory and
 *            cannot be recovered reliably from the row alone.
 *
 * After remapping, ALTERs the column to INT NOT NULL DEFAULT 1 (the
 * journeyStatusMap.waiting id). Uses information_schema so it is a no-op on
 * fresh DBs where Database.js already declares INT.
 */
const ensureDriverQueueStatusJourneyMapInt = async (connection) => {
  const dbName = dbConfig.database;

  const [rows] = await connection.query(
    `SELECT COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
     FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'DriverQueue' AND column_name = 'status'`,
    [dbName],
  );
  if (rows.length === 0) return;
  if (
    rows[0].COLUMN_TYPE &&
    rows[0].COLUMN_TYPE.toLowerCase().startsWith("int")
  ) {
    return; // already migrated
  }

  // Stage 1: relax the column to VARCHAR so the remap can write both the legacy
  // strings and the incoming numeric ids without ENUM "Data truncated" errors.
  await connection.query(
    `ALTER TABLE DriverQueue MODIFY COLUMN \`status\` VARCHAR(30) NOT NULL DEFAULT 'waiting'`,
  );

  // Stage 2: remap every legacy string to its journeyStatusMap id (as a string).
  await connection.query(
    `UPDATE DriverQueue dq
     LEFT JOIN ShipperRequest sr ON sr.shipperRequestUniqueId = dq.shipperRequestUniqueId
     LEFT JOIN JourneyDecisions jd ON jd.shipperRequestId = sr.shipperRequestId
     LEFT JOIN Journey j ON j.journeyDecisionUniqueId = jd.journeyDecisionUniqueId AND j.journeyStatusId = 9
     SET dq.status = CASE
       WHEN dq.status = 'waiting' THEN '1'
       WHEN dq.status = 'requested' THEN '2'
       WHEN dq.status = 'agreed' THEN '3'
       WHEN dq.status = 'notagreed' THEN '18'
       WHEN dq.status = 'removed' AND j.journeyUniqueId IS NOT NULL THEN '9'
       WHEN dq.status = 'removed' THEN '12'
       ELSE '12'
     END`,
  );

  // Stage 3: tighten back to the canonical INT (journeyStatusMap waiting id).
  await connection.query(
    `ALTER TABLE DriverQueue MODIFY COLUMN \`status\` INT NOT NULL DEFAULT 1`,
  );
  logger.info(
    "Migration: converted DriverQueue.status ENUM → journeyStatusMap INT id",
  );
};

// Reconcile any columns that live in Database.js (the schema source of truth)
// but are missing from an existing table in the live DB.
//
// Because CREATE TABLE IF NOT EXISTS is a no-op for tables that already exist,
// columns added to the schema later are never picked up automatically. This
// holds the exact DDL (derived from Database.js) for those columns and, after
// checking information_schema, ALTERs in the missing ones. Idempotent — same
// pattern as the other ensure* helpers. Extend the map whenever the schema
// grows a column that an older DB won't have.
const SCHEMA_GAP_COLUMNS = {
  ShipperRequest: [
    { name: "isPodRequired", ddl: "BOOLEAN NOT NULL DEFAULT TRUE" },
  ],
  ShipperRequestBatch: [
    { name: "isPodRequired", ddl: "BOOLEAN NOT NULL DEFAULT TRUE" },
  ],
  Journey: [
    { name: "journeyGoingToLoadingLat", ddl: "DECIMAL(10, 8) NULL" },
    { name: "journeyGoingToLoadingLng", ddl: "DECIMAL(11, 8) NULL" },
    { name: "journeyGoingToLoadingAt", ddl: "DATETIME NULL" },
    { name: "journeyLoadingStartedLat", ddl: "DECIMAL(10, 8) NULL" },
    { name: "journeyLoadingStartedLng", ddl: "DECIMAL(11, 8) NULL" },
    { name: "loadingStartedAt", ddl: "DATETIME NULL" },
    { name: "journeyLoadingCompletedLat", ddl: "DECIMAL(10, 8) NULL" },
    { name: "journeyLoadingCompletedLng", ddl: "DECIMAL(11, 8) NULL" },
    { name: "loadingCompletedAt", ddl: "DATETIME NULL" },
    { name: "journeyStartedAt", ddl: "DATETIME NULL" },
    { name: "journeyStartedByUser", ddl: "VARCHAR(36) NULL" },
    { name: "journeyCompletedAt", ddl: "DATETIME NULL" },
    { name: "journeyCompletedByUser", ddl: "VARCHAR(36) NULL" },
    { name: "journeyProofOfLoading", ddl: "TEXT NULL" },
  ],
  // Login/verification OTP hardening: TTL, failed-attempt counter and an
  // escalating account lockout enforced in Services/User/auth/otp.service.js.
  CompanyBidVehicleAssignment: [
    { name: "isDriverExitSeenByCompany", ddl: "ENUM('no need to see it','not seen by company yet','seen by company') NULL DEFAULT NULL" },
    { name: "driverExitSeenByCompanyAt", ddl: "DATETIME NULL" },
    { name: "driverExitSeenByUserUniqueId", ddl: "VARCHAR(36) NULL" },
  ],
  usersCredential: [
    { name: "loginOtpExpiresAt", ddl: "DATETIME NULL" },
    { name: "loginOtpAttempts", ddl: "INT NOT NULL DEFAULT 0" },
    { name: "loginOtpLockedUntil", ddl: "DATETIME NULL" },
    { name: "loginOtpLockoutLevel", ddl: "INT NOT NULL DEFAULT 0" },
  ],
};

const ensureSchemaColumnCompleteness = async (connection) => {
  const dbName = dbConfig.database;

  for (const [tableName, columns] of Object.entries(SCHEMA_GAP_COLUMNS)) {
    const [tableRows] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM information_schema.tables
       WHERE table_schema = ? AND table_name = ?`,
      [dbName, tableName],
    );
    if (tableRows[0].cnt === 0) continue; // table not created yet — skip

    const [existingRows] = await connection.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = ? AND table_name = ?`,
      [dbName, tableName],
    );
    const existing = new Set(
      existingRows.map((r) =>
        String(r.column_name ?? r.COLUMN_NAME ?? "").toLowerCase(),
      ),
    );

    for (const col of columns) {
      if (existing.has(col.name.toLowerCase())) continue;
      await connection.query(
        `ALTER TABLE \`${tableName}\` ADD COLUMN \`${col.name}\` ${col.ddl}`,
      );
      logger.info(`Migration: added ${tableName}.${col.name} column`);
    }
  }
};

/**
 * Add UserDeposit.externalTransactionId on existing deployments.
 *
 * SantimPay's txnId used to be written into `depositURL`, destroying the
 * original checkout reference. The webhook now keeps `depositURL` and stores
 * the gateway reference separately. A unique index makes the same gateway
 * transaction impossible to attach to two deposits. Idempotent — checks
 * information_schema before each ALTER and no-ops when the table is absent.
 */
const ensureUserDepositExternalTransactionId = async (connection) => {
  const dbName = dbConfig.database;

  const [tableRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.tables
     WHERE table_schema = ? AND table_name = 'UserDeposit'`,
    [dbName],
  );
  if (Number(tableRows[0].cnt) === 0) return;

  const [columnRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'UserDeposit'
       AND column_name = 'externalTransactionId'`,
    [dbName],
  );
  if (Number(columnRows[0].cnt) === 0) {
    await connection.query(
      `ALTER TABLE UserDeposit
       ADD COLUMN externalTransactionId VARCHAR(255) NULL`,
    );
    logger.info("Migration: added UserDeposit.externalTransactionId column");
  }

  const [indexRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'UserDeposit'
       AND index_name = 'uq_userDeposit_externalTransactionId'`,
    [dbName],
  );
  if (Number(indexRows[0].cnt) === 0) {
    await connection.query(
      `ALTER TABLE UserDeposit
       ADD UNIQUE KEY uq_userDeposit_externalTransactionId (externalTransactionId)`,
    );
    logger.info(
      "Migration: added UserDeposit.externalTransactionId unique index",
    );
  }
};

/**
 * Unify driver and company money on the existing payment/ledger tables.
 *
 * `UserDeposit`, `UserBalance`, and `UserSubscription` now support two owner
 * types: DRIVER (Users.userUniqueId) and COMPANY
 * (TransportCompany.companyUniqueId). The owner column is `userUniqueId` and
 * is paired with `ownerType`; it intentionally has no FK because it may point
 * at either table. Every *CreatedBy/*UpdatedBy/*DeletedBy column stays a
 * human actor with its Users FK.
 *
 * Idempotent: checks information_schema before every rename/ALTER and no-ops
 * when a table is absent (fresh DBs created from Database/schema already have
 * the final shape).
 */
const ensureUnifiedPaymentOwnerColumns = async (connection) => {
  const dbName = dbConfig.database;

  const tableExists = async (tableName) => {
    const [rows] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM information_schema.tables
       WHERE table_schema = ? AND table_name = ?`,
      [dbName, tableName],
    );
    return Number(rows[0].cnt) > 0;
  };

  const columnExists = async (tableName, columnName) => {
    const [rows] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM information_schema.columns
       WHERE table_schema = ? AND table_name = ? AND column_name = ?`,
      [dbName, tableName, columnName],
    );
    return Number(rows[0].cnt) > 0;
  };

  const indexExists = async (tableName, indexName) => {
    const [rows] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM information_schema.statistics
       WHERE table_schema = ? AND table_name = ? AND index_name = ?`,
      [dbName, tableName, indexName],
    );
    return Number(rows[0].cnt) > 0;
  };

  const dropUsersForeignKeyOnColumn = async (tableName, columnName) => {
    const [rows] = await connection.query(
      `SELECT CONSTRAINT_NAME AS constraintName
       FROM information_schema.KEY_COLUMN_USAGE
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
         AND COLUMN_NAME = ? AND REFERENCED_TABLE_NAME = 'Users'`,
      [dbName, tableName, columnName],
    );
    for (const row of rows) {
      const name = row.constraintName ?? row.CONSTRAINT_NAME;
      if (!name) continue;
      await connection.query(
        `ALTER TABLE \`${tableName}\` DROP FOREIGN KEY \`${name}\``,
      );
      logger.info(
        `Migration: dropped FK ${name} on ${tableName}.${columnName}`,
      );
    }
  };

  const renameOwnerColumn = async (tableName) => {
    if (!(await columnExists(tableName, "driverUniqueId"))) return;
    if (await columnExists(tableName, "userUniqueId")) return;
    await dropUsersForeignKeyOnColumn(tableName, "driverUniqueId");
    await connection.query(
      `ALTER TABLE \`${tableName}\`
       CHANGE COLUMN driverUniqueId userUniqueId VARCHAR(36) NOT NULL`,
    );
    logger.info(
      `Migration: renamed ${tableName}.driverUniqueId to userUniqueId`,
    );
  };

  const ensureOwnerType = async (tableName) => {
    if (await columnExists(tableName, "ownerType")) return;
    await connection.query(
      `ALTER TABLE \`${tableName}\`
       ADD COLUMN ownerType ENUM('DRIVER','COMPANY') NOT NULL DEFAULT 'DRIVER'`,
    );
    logger.info(`Migration: added ${tableName}.ownerType column`);
  };

  const ensureIndex = async (tableName, indexName, ddl) => {
    if (await indexExists(tableName, indexName)) return;
    await connection.query(ddl);
    logger.info(`Migration: added index ${indexName} on ${tableName}`);
  };

  if (await tableExists("UserDeposit")) {
    await renameOwnerColumn("UserDeposit");
    await dropUsersForeignKeyOnColumn("UserDeposit", "userUniqueId");
    await ensureOwnerType("UserDeposit");
    await ensureIndex(
      "UserDeposit",
      "idx_userDeposit_owner",
      `ALTER TABLE UserDeposit
       ADD INDEX idx_userDeposit_owner (ownerType, userUniqueId)`,
    );
    await ensureIndex(
      "UserDeposit",
      "idx_userDeposit_owner_status",
      `ALTER TABLE UserDeposit
       ADD INDEX idx_userDeposit_owner_status (ownerType, userUniqueId, depositStatus)`,
    );
  }

  if (await tableExists("UserBalance")) {
    await dropUsersForeignKeyOnColumn("UserBalance", "userUniqueId");
    await ensureOwnerType("UserBalance");
    await ensureIndex(
      "UserBalance",
      "idx_userBalance_owner",
      `ALTER TABLE UserBalance
       ADD INDEX idx_userBalance_owner (ownerType, userUniqueId, userBalanceId)`,
    );

    const [typeRows] = await connection.query(
      `SELECT COLUMN_TYPE AS columnType FROM information_schema.columns
       WHERE table_schema = ? AND table_name = 'UserBalance'
         AND column_name = 'transactionType'`,
      [dbName],
    );
    const columnType = String(
      typeRows[0]?.columnType ?? typeRows[0]?.COLUMN_TYPE ?? "",
    );
    if (!columnType.includes("Expense")) {
      await connection.query(
        `ALTER TABLE UserBalance MODIFY COLUMN transactionType
         ENUM('Deposit','Commission','Transfer','Refund','Subscription',
              'freeGift','Expense','Adjustment') NOT NULL`,
      );
      logger.info("Migration: extended UserBalance.transactionType enum");
    }
  }

  if (await tableExists("UserSubscription")) {
    await renameOwnerColumn("UserSubscription");
    await dropUsersForeignKeyOnColumn("UserSubscription", "userUniqueId");
    await ensureOwnerType("UserSubscription");
    await ensureIndex(
      "UserSubscription",
      "idx_userSubscription_owner",
      `ALTER TABLE UserSubscription
       ADD INDEX idx_userSubscription_owner (ownerType, userUniqueId, endDate)`,
    );
  }

  if (await tableExists("SubscriptionPlan")) {
    if (!(await columnExists("SubscriptionPlan", "audience"))) {
      await connection.query(
        `ALTER TABLE SubscriptionPlan
         ADD COLUMN audience ENUM('DRIVER','COMPANY','BOTH')
         NOT NULL DEFAULT 'DRIVER'`,
      );
      logger.info("Migration: added SubscriptionPlan.audience column");
    }
  }

  // Audit snapshots copy the source row verbatim, so their column set has to
  // keep pace with the source schema. These are idempotent no-ops once done.
  if (
    (await tableExists("SubscriptionPlanHistory")) &&
    !(await columnExists("SubscriptionPlanHistory", "audience"))
  ) {
    await connection.query(
      `ALTER TABLE SubscriptionPlanHistory
       ADD COLUMN audience ENUM('DRIVER','COMPANY','BOTH')
       NOT NULL DEFAULT 'DRIVER'`,
    );
    logger.info("Migration: added SubscriptionPlanHistory.audience column");
  }

  if (await tableExists("UserSubscriptionHistory")) {
    await renameOwnerColumn("UserSubscriptionHistory");
    if (!(await columnExists("UserSubscriptionHistory", "userUniqueId"))) {
      await connection.query(
        `ALTER TABLE UserSubscriptionHistory
         ADD COLUMN userUniqueId VARCHAR(36) NULL`,
      );
      logger.info(
        "Migration: added UserSubscriptionHistory.userUniqueId column",
      );
    }
    await ensureOwnerType("UserSubscriptionHistory");
  }

  if (await tableExists("UserBalanceHistory")) {
    await ensureOwnerType("UserBalanceHistory");

    const [historyTypeRows] = await connection.query(
      `SELECT COLUMN_TYPE AS columnType FROM information_schema.columns
       WHERE table_schema = ? AND table_name = 'UserBalanceHistory'
         AND column_name = 'transactionType'`,
      [dbName],
    );
    const historyColumnType = String(
      historyTypeRows[0]?.columnType ?? historyTypeRows[0]?.COLUMN_TYPE ?? "",
    );
    if (!historyColumnType.includes("Expense")) {
      await connection.query(
        `ALTER TABLE UserBalanceHistory MODIFY COLUMN transactionType
         ENUM('Deposit','Commission','Transfer','Refund','Subscription',
              'freeGift','Expense','Adjustment') NOT NULL`,
      );
      logger.info(
        "Migration: extended UserBalanceHistory.transactionType enum",
      );
    }
  }
};

/**
 * Rebuild DriverQueueHistory as a SNAPSHOT mirror of DriverQueue (equal column
 * number) when the table still has the legacy columnName/oldValue/newValue
 * pivot shape. The pivot layout is replaced wholesale because restructuring
 * means a different column set — history is purely an audit trail, so dropping
 * it is safe. Idempotent: no-op once the table has the 21 DriverQueue columns
 * (i.e. no `columnName` and a `status` column present). Uses information_schema
 * so it is a no-op on fresh DBs created by Database.js.
 */
const ensureDriverQueueHistorySnapshotShape = async (connection) => {
  const dbName = dbConfig.database;

  const [tableRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.tables
     WHERE table_schema = ? AND table_name = 'DriverQueueHistory'`,
    [dbName],
  );
  if (tableRows[0].cnt === 0) return;

  const [existingRows] = await connection.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'DriverQueueHistory'`,
    [dbName],
  );
  const existing = new Set(
    existingRows.map((r) =>
      String(r.column_name ?? r.COLUMN_NAME ?? "").toLowerCase(),
    ),
  );

  const needsRebuild = existing.has("columnname") || !existing.has("status");
  if (!needsRebuild) return;

  await connection.query(`DROP TABLE IF EXISTS DriverQueueHistory`);
  await connection.query(driverQueueHistoryDdl);
  logger.info(
    "Migration: rebuilt DriverQueueHistory as snapshot mirror of DriverQueue",
  );
};

/**
 * CWE-799: create the shared per-identity OTP issuance throttle table on
 * existing deployments. Fresh databases already get it from the ordered schema
 * slices, but CREATE TABLE IF NOT EXISTS is a no-op for an existing database,
 * so the migration runner must install it explicitly.
 */
const ensureOtpIssuanceThrottleTable = async (connection) => {
  const dbName = dbConfig.database;
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS tableExists FROM information_schema.tables
     WHERE table_schema = ? AND table_name = 'OtpIssuanceThrottle'`,
    [dbName],
  );

  if (Number(rows?.[0]?.tableExists) > 0) return;

  await connection.query(otpIssuanceThrottleDdl);
  logger.info("Migration: added OtpIssuanceThrottle table");
};

/**
 * CWE-613: existing deployments need the refresh-token hash column that fresh
 * databases get from Database/schema/22_sessions.js. The hash is what makes a
 * rotated refresh token stop working.
 */
const ensureSessionRefreshTokenColumn = async (connection) => {
  const dbName = dbConfig.database;
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS columnExists FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'UserSessions' AND column_name = 'refreshTokenHash'`,
    [dbName],
  );

  if (Number(rows?.[0]?.columnExists) > 0) return;

  await connection.query(
    `ALTER TABLE UserSessions
       ADD COLUMN refreshTokenHash CHAR(64) NULL AFTER expiresAt,
       ADD INDEX idx_sessions_refresh (refreshTokenHash)`,
  );
  logger.info("Migration: added UserSessions.refreshTokenHash");
};

const ensureCompanyStatusTables = async (connection) => {
  await connection.query(companyStatusDdl);
};

/**
 * Apply all idempotent schema migrations for existing deployments.
 *
 * Most migrations remain separate from createTable() so startup does not
 * implicitly rebuild or drop schema objects. The membershipStatus conversion
 * is also run by createTable() because application queries depend on it.
 * Fresh databases get the current shape from Database/schema/*.js and
 * HistoryTables.js.
 */
/**
 * Idempotent pending-receipt flag on Journey. Fresh databases get the column
 * from Database/schema/06_driver_orders.js; existing deployments get it here.
 * When the column is added, existing journeys that already have a non-voided
 * platform receipt are marked issued so only pending jobs are listed.
 */
const ensureJourneyReceiptIssuedColumn = async (connection) => {
  const dbName = dbConfig.database;

  const [tableRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.tables
     WHERE table_schema = ? AND table_name = 'Journey'`,
    [dbName],
  );
  if (Number(tableRows[0].cnt) === 0) return;

  const [colRows] = await connection.query(
    `SELECT column_name AS columnName
     FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'Journey'
       AND column_name = 'journeyReceiptIssued'`,
    [dbName],
  );
  if (colRows.length === 0) {
    await connection.query(
      `ALTER TABLE Journey
         ADD COLUMN journeyReceiptIssued TINYINT(1) NOT NULL DEFAULT 0`,
    );
    logger.info("Migration: added Journey.journeyReceiptIssued column");

    const [receiptTableRows] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM information_schema.tables
       WHERE table_schema = ? AND table_name = 'JobRecite'`,
      [dbName],
    );
    if (Number(receiptTableRows[0].cnt) > 0) {
      await connection.query(
        `UPDATE Journey j
           JOIN JobRecite jr
             ON jr.jobType = 'TRANSPORT_JOURNEY'
            AND jr.jobUniqueId = j.journeyUniqueId
            AND jr.transactionType = 'JOB_COMPLETION'
            AND jr.receiptStatus IN ('issued', 'pending_fiscal', 'draft', 'fiscal_failed')
            SET j.journeyReceiptIssued = 1`,
      );
      logger.info("Migration: backfilled Journey.journeyReceiptIssued from JobRecite");
    }
  }

  const [indexRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'Journey'
       AND index_name = 'idx_journey_receipt_pending'`,
    [dbName],
  );
  if (Number(indexRows[0].cnt) === 0) {
    await connection.query(
      `ALTER TABLE Journey
         ADD INDEX idx_journey_receipt_pending (journeyReceiptIssued, journeyCompletedAt)`,
    );
    logger.info("Migration: added Journey.idx_journey_receipt_pending index");
  }
};

/**
 * Idempotent backfill for off-platform receipts. An off-platform receipt
 * creates its own completed journey and stores that journey id in
 * `serviceSnapshot`. Mark those journeys as receipted so they never come back
 * in the company pending journeys list. Runs at every start and touches only
 * rows still flagged 0.
 */
const backfillOffPlatformJourneyReceipts = async (connection) => {
  const dbName = dbConfig.database;
  const [tableRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.tables
     WHERE table_schema = ? AND table_name = 'JobRecite'`,
    [dbName],
  );
  if (Number(tableRows[0].cnt) === 0) return;

  const [result] = await connection.query(
    `UPDATE Journey j
       JOIN JobRecite jr
         ON jr.jobType = 'TRANSPORT_JOURNEY'
        AND jr.jobSource = 'OFF_PLATFORM'
        AND jr.transactionType = 'JOB_COMPLETION'
        AND jr.receiptStatus <> 'voided'
        AND JSON_UNQUOTE(JSON_EXTRACT(jr.serviceSnapshot, '$.journeyUniqueId')) = j.journeyUniqueId
        SET j.journeyReceiptIssued = 1
      WHERE j.journeyReceiptIssued = 0`,
  );
  if (result?.affectedRows > 0) {
    logger.info(
      `Migration: marked ${result.affectedRows} off-platform journeys as receipted`,
    );
  }
};

/**
 * Idempotent EIMS fiscal traceability migration for JobRecite plus the
 * JobReciteEvent audit table. Fresh databases get these from
 * Database/schema/24_receipts.js; existing deployments get the missing
 * columns/index/table via information_schema checks.
 */
const ensureJobReciteIncomeLinkColumn = async (connection) => {
  const dbName = dbConfig.database;
  const [tableRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.tables
     WHERE table_schema = ? AND table_name = 'JobRecite'`,
    [dbName],
  );
  if (Number(tableRows[0].cnt) === 0) return;

  const [colRows] = await connection.query(
    `SELECT column_name AS columnName, column_type AS columnType
     FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'JobRecite'
       AND column_name IN ('companyIncomeUniqueId', 'jobSource')`,
    [dbName],
  );
  const byName = new Map(colRows.map((row) => [row.columnName, row.columnType]));
  if (!byName.has("companyIncomeUniqueId")) {
    await connection.query(
      `ALTER TABLE JobRecite
         ADD COLUMN companyIncomeUniqueId VARCHAR(36) NULL DEFAULT NULL`,
    );
    logger.info("Migration: added JobRecite.companyIncomeUniqueId column");
  }
  if (byName.has("jobSource") && !String(byName.get("jobSource")).includes("MANUAL_INCOME")) {
    await connection.query(
      `ALTER TABLE JobRecite
         MODIFY COLUMN jobSource ENUM('PLATFORM_JOURNEY', 'OFF_PLATFORM', 'MANUAL_INCOME')
         NOT NULL DEFAULT 'PLATFORM_JOURNEY'`,
    );
    logger.info("Migration: added MANUAL_INCOME to JobRecite.jobSource");
  }

  // Backfill old journey receipts from the journey income row. A voided row
  // never takes the link, and an income that another receipt already holds is
  // skipped: one job keeps one live receipt, and the unique key never clashes.
  const [unlinkedReceipts] = await connection.query(
    `SELECT jr.jobReciteUniqueId, jr.companyUniqueId, jr.jobSource,
            jr.jobUniqueId,
            JSON_UNQUOTE(JSON_EXTRACT(jr.serviceSnapshot, '$.journeyUniqueId')) AS snapshotJourneyId
       FROM JobRecite jr
      WHERE jr.companyIncomeUniqueId IS NULL
        AND jr.jobType = 'TRANSPORT_JOURNEY'
        AND jr.receiptStatus <> 'voided'
        AND jr.jobSource IN ('PLATFORM_JOURNEY', 'OFF_PLATFORM')`,
  );
  for (const receipt of unlinkedReceipts || []) {
    const journeyId =
      receipt.jobSource === "OFF_PLATFORM"
        ? receipt.snapshotJourneyId
        : receipt.jobUniqueId;
    if (!journeyId) continue;
    const [incomeRows] = await connection.query(
      `SELECT companyIncomeUniqueId
         FROM CompanyIncome
        WHERE companyUniqueId = ? AND journeyUniqueId = ? AND deletedAt IS NULL
        ORDER BY companyIncomeId DESC LIMIT 1`,
      [receipt.companyUniqueId, journeyId],
    );
    const incomeId = incomeRows?.[0]?.companyIncomeUniqueId;
    if (!incomeId) continue;
    const [linkedRows] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM JobRecite WHERE companyIncomeUniqueId = ?`,
      [incomeId],
    );
    if (Number(linkedRows?.[0]?.cnt || 0) > 0) continue;
    await connection.query(
      `UPDATE JobRecite
          SET companyIncomeUniqueId = ?
        WHERE jobReciteUniqueId = ? AND companyIncomeUniqueId IS NULL`,
      [incomeId, receipt.jobReciteUniqueId],
    );
  }

  const [idxRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'JobRecite'
       AND index_name = 'uk_job_recite_company_income'`,
    [dbName],
  );
  if (Number(idxRows[0].cnt) === 0) {
    await connection.query(
      `ALTER TABLE JobRecite
         ADD UNIQUE INDEX uk_job_recite_company_income (companyIncomeUniqueId)`,
    );
    logger.info("Migration: added JobRecite.uk_job_recite_company_income index");
  }

  // Receipt numbers are unique per company, not globally. Replace the old
  // global unique index with a (companyUniqueId, receiptNumber) unique index.
  const [oldNumberIdx] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'JobRecite'
       AND index_name = 'uk_job_recite_number'`,
    [dbName],
  );
  if (Number(oldNumberIdx[0].cnt) > 0) {
    await connection.query(
      `ALTER TABLE JobRecite DROP INDEX uk_job_recite_number`,
    );
    logger.info("Migration: dropped global JobRecite.uk_job_recite_number index");
  }
  const [newNumberIdx] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'JobRecite'
       AND index_name = 'uk_job_recite_company_number'`,
    [dbName],
  );
  if (Number(newNumberIdx[0].cnt) === 0) {
    await connection.query(
      `ALTER TABLE JobRecite
         ADD UNIQUE INDEX uk_job_recite_company_number (companyUniqueId, receiptNumber)`,
    );
    logger.info("Migration: added JobRecite.uk_job_recite_company_number index");
  }
};

const ensureJobReciteEimsColumns = async (connection) => {
  const dbName = dbConfig.database;

  const [tableRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.tables
     WHERE table_schema = ? AND table_name = 'JobRecite'`,
    [dbName],
  );
  if (Number(tableRows[0].cnt) === 0) return;

  const eimsColumns = {
    eimsDocumentType: "VARCHAR(20) NULL",
    eimsDocumentNumber: "VARCHAR(100) NULL",
    eimsInvoiceCounter: "VARCHAR(50) NULL",
    eimsPreviousIrn: "VARCHAR(100) NULL",
    eimsIrn: "VARCHAR(100) NULL",
    eimsRrn: "VARCHAR(100) NULL",
    eimsSignedQr: "TEXT NULL",
    eimsSignedInvoice: "LONGTEXT NULL",
    eimsInvoiceSignature: "TEXT NULL",
    eimsAckDate: "VARCHAR(50) NULL",
    eimsCancelledAt: "DATETIME NULL",
    eimsCancelResponse: "JSON NULL",
    eimsLastAttemptAt: "DATETIME NULL",
  };

  const [colRows] = await connection.query(
    `SELECT column_name AS columnName
     FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'JobRecite'`,
    [dbName],
  );
  const existing = new Set(colRows.map((row) => row.columnName));
  for (const [columnName, definition] of Object.entries(eimsColumns)) {
    if (existing.has(columnName)) continue;
    await connection.query(
      `ALTER TABLE JobRecite ADD COLUMN \`${columnName}\` ${definition}`,
    );
    logger.info(`Migration: added JobRecite.${columnName} column`);
  }

  const [indexRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'JobRecite'
       AND index_name = 'idx_job_recite_eims_irn'`,
    [dbName],
  );
  if (Number(indexRows[0].cnt) === 0) {
    await connection.query(
      `ALTER TABLE JobRecite ADD INDEX idx_job_recite_eims_irn (eimsIrn)`,
    );
    logger.info("Migration: added JobRecite.idx_job_recite_eims_irn index");
  }

  const [eventTableRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.tables
     WHERE table_schema = ? AND table_name = 'JobReciteEvent'`,
    [dbName],
  );
  if (Number(eventTableRows[0].cnt) === 0) {
    await connection.query(`
      CREATE TABLE JobReciteEvent (
          jobReciteEventId BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
          jobReciteEventUniqueId VARCHAR(36) NOT NULL,
          jobReciteUniqueId VARCHAR(36) NOT NULL,
          eventType VARCHAR(50) NOT NULL,
          eventStatus VARCHAR(30) NULL,
          fiscalProvider VARCHAR(50) NULL,
          requestPayload JSON NULL,
          responsePayload JSON NULL,
          errorCode VARCHAR(100) NULL,
          errorMessage TEXT NULL,
          actorUserUniqueId VARCHAR(36) NULL,
          createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE KEY uk_job_recite_event_unique_id (jobReciteEventUniqueId),
          KEY idx_job_recite_event_receipt (jobReciteUniqueId, createdAt),
          CONSTRAINT fk_job_recite_event_receipt
              FOREIGN KEY (jobReciteUniqueId) REFERENCES JobRecite(jobReciteUniqueId),
          CONSTRAINT fk_job_recite_event_actor
              FOREIGN KEY (actorUserUniqueId) REFERENCES Users(userUniqueId)
      )
    `);
    logger.info("Migration: created JobReciteEvent table");
  }
};

/**
 * Idempotent company income/expense ledger migration for existing deployments.
 * Fresh databases get the same tables from Database/schema/25_company_finance.js.
 */
const ensureCompanyFinanceTables = async (connection) => {
  await connection.query(companyFinanceDdl);
  const {
    ensureCompanyFinanceLookups,
  } = require("../CompanyFinance/companyFinance.service");
  await ensureCompanyFinanceLookups(connection);
  await ensureCompanyIncomeSettlementColumns(connection);
};

/**
 * Idempotent settlement/payment-link columns for pre-existing CompanyIncome
 * tables. New databases receive them from 25_company_finance.js directly.
 */
const ensureCompanyIncomeSettlementColumns = async (connection) => {
  const dbName = dbConfig.database;
  const [tableRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.tables
     WHERE table_schema = ? AND table_name = 'CompanyIncome'`,
    [dbName],
  );
  if (Number(tableRows[0].cnt) === 0) return;

  const [colRows] = await connection.query(
    `SELECT column_name AS columnName FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'CompanyIncome'`,
    [dbName],
  );
  const existing = new Set(colRows.map((row) => row.columnName));
  const settlementColumns = {
    settlementStatus: "ENUM('ACCRUED','SETTLED','REVERSED') NOT NULL DEFAULT 'ACCRUED'",
    paymentUniqueId: "VARCHAR(36) NULL",
    settledAt: "DATETIME NULL",
    settlementReference: "VARCHAR(120) NULL",
  };
  for (const [columnName, definition] of Object.entries(settlementColumns)) {
    if (existing.has(columnName)) continue;
    await connection.query(
      `ALTER TABLE CompanyIncome ADD COLUMN \`${columnName}\` ${definition}`,
    );
    logger.info(`Migration: added CompanyIncome.${columnName} column`);
  }

  const [fkRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.table_constraints
     WHERE table_schema = ? AND table_name = 'CompanyIncome'
       AND constraint_name = 'fk_company_income_payment'`,
    [dbName],
  );
  if (Number(fkRows[0].cnt) === 0) {
    await connection.query(
      `ALTER TABLE CompanyIncome
         ADD CONSTRAINT fk_company_income_payment
         FOREIGN KEY (paymentUniqueId) REFERENCES JourneyPayments(paymentUniqueId)`,
    );
    logger.info("Migration: added CompanyIncome.fk_company_income_payment");
  }

  const [indexRows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
     WHERE table_schema = ? AND table_name = 'CompanyIncome'
       AND index_name = 'idx_company_income_settlement'`,
    [dbName],
  );
  if (Number(indexRows[0].cnt) === 0) {
    await connection.query(
      `ALTER TABLE CompanyIncome
         ADD INDEX idx_company_income_settlement (companyUniqueId, settlementStatus, incomeDate)`,
    );
    logger.info("Migration: added CompanyIncome.idx_company_income_settlement index");
  }
};

/**
 * Idempotent company fleet location tables migration. Fresh databases get the
 * same tables from Database/schema/31_company_vehicle_location.js.
 */
const ensureCompanyVehicleLocationTables = async (connection) => {
  await connection.query(companyVehicleLocationDdl);

  const dbName = dbConfig.database;
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.columns
      WHERE table_schema = ? AND table_name = 'CompanyVehicleLocationLatest'
        AND column_name = 'locationLatestId'`,
    [dbName],
  );
  if (Number(rows?.[0]?.cnt || 0) === 0) {
    // Older table used companyVehicleUniqueId as its primary key. Add its own
    // auto-increment id and UUID, and keep one row per fleet vehicle.
    await connection.query(
      `ALTER TABLE CompanyVehicleLocationLatest
         DROP PRIMARY KEY,
         ADD COLUMN locationLatestId INT NOT NULL AUTO_INCREMENT PRIMARY KEY FIRST,
         ADD COLUMN locationLatestUniqueId VARCHAR(36) NULL AFTER locationLatestId,
         ADD UNIQUE KEY uq_companyVehLocLatest_companyVehicle (companyVehicleUniqueId)`,
    );
    await connection.query(
      `UPDATE CompanyVehicleLocationLatest
          SET locationLatestUniqueId = UUID()
        WHERE locationLatestUniqueId IS NULL`,
    );
    await connection.query(
      `ALTER TABLE CompanyVehicleLocationLatest
         MODIFY COLUMN locationLatestUniqueId VARCHAR(36) NOT NULL,
         ADD UNIQUE KEY uq_companyVehLocLatest_uniqueId (locationLatestUniqueId)`,
    );
    logger.info(
      "Migration: added CompanyVehicleLocationLatest id and uniqueId columns",
    );
  }

  // Older tables stored companyUniqueId and vehicleUniqueId too. Read them
  // from CompanyVehicle with a join instead, so drop the copies.
  for (const tableName of [
    "CompanyVehicleLocationLatest",
    "CompanyVehicleLocationPoint",
  ]) {
    const legacyColumns = ["companyUniqueId", "vehicleUniqueId"];
    const [cols] = await connection.query(
      `SELECT column_name AS name FROM information_schema.columns
        WHERE table_schema = ? AND table_name = ? AND column_name IN (?)`,
      [dbName, tableName, legacyColumns],
    );
    if (!cols || cols.length === 0) continue;

    const [fks] = await connection.query(
      `SELECT DISTINCT constraint_name AS name
         FROM information_schema.key_column_usage
        WHERE table_schema = ? AND table_name = ?
          AND referenced_table_name IS NOT NULL
          AND column_name IN (?)`,
      [dbName, tableName, legacyColumns],
    );
    for (const fk of fks || []) {
      await connection.query(
        `ALTER TABLE \`${tableName}\` DROP FOREIGN KEY \`${fk.name}\``,
      );
    }
    const [indexes] = await connection.query(
      `SELECT DISTINCT index_name AS name FROM information_schema.statistics
        WHERE table_schema = ? AND table_name = ?
          AND column_name IN (?) AND index_name <> 'PRIMARY'`,
      [dbName, tableName, legacyColumns],
    );
    for (const idx of indexes || []) {
      await connection.query(
        `ALTER TABLE \`${tableName}\` DROP INDEX \`${idx.name}\``,
      );
    }
    await connection.query(
      `ALTER TABLE \`${tableName}\`
         DROP COLUMN companyUniqueId,
         DROP COLUMN vehicleUniqueId`,
    );
    logger.info(
      `Migration: dropped legacy company/vehicle columns from ${tableName}`,
    );
  }
};

/**
 * Idempotent company income commission rate table migration. Fresh databases
 * get the same table from Database/schema/27_company_commission_rates.js.
 */
const ensureCompanyIncomeCommissionTable = async (connection) => {
  await connection.query(companyCommissionDdl);
};

/**
 * Idempotent tax rate table migration. Fresh databases get the same table
 * from Database/schema/28_tax_rates.js, and the predefined rows are seeded
 * here for existing deployments.
 */
const ensureTaxRateTable = async (connection) => {
  await connection.query(taxRateDdl);
  const {
    ensureTaxRateLookups,
  } = require("../Receipts/taxRate.service");
  await ensureTaxRateLookups(connection);
};

/**
 * Idempotent company finance extension migration: cash/bank accounts,
 * transfers, partial collections, audit log, period lock, payout status,
 * expense attachments, and posting account links.
 */
const ensureCompanyFinanceExtensions = async (connection) => {
  const dbName = dbConfig.database;
  await connection.query(companyFinanceExtensionsDdl);

  const hasColumn = async (tableName, columnName) => {
    const [rows] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM information_schema.columns
        WHERE table_schema = ? AND table_name = ? AND column_name = ?`,
      [dbName, tableName, columnName],
    );
    return Number(rows?.[0]?.cnt || 0) > 0;
  };
  const addColumn = async (tableName, columnName, definition) => {
    if (await hasColumn(tableName, columnName)) return;
    await connection.query(
      `ALTER TABLE \`${tableName}\` ADD COLUMN \`${columnName}\` ${definition}`,
    );
    logger.info(`Migration: added ${tableName}.${columnName} column`);
  };

  await addColumn(
    "CompanyExpense",
    "attachmentUrl",
    "VARCHAR(1000) NULL",
  );
  await addColumn(
    "CompanyExpense",
    "accountUniqueId",
    "VARCHAR(36) NULL",
  );
  await addColumn(
    "CompanyIncome",
    "accountUniqueId",
    "VARCHAR(36) NULL",
  );
  await addColumn(
    "CompanyFinanceAccount",
    "accountNumber",
    "VARCHAR(64) NULL",
  );
  await addColumn(
    "CompanyFinanceAccount",
    "institutionUniqueId",
    "VARCHAR(36) NULL",
  );

  const [accountInstitutionIdx] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
      WHERE table_schema = ? AND table_name = 'CompanyFinanceAccount'
        AND index_name = 'idx_company_finance_account_institution'`,
    [dbName],
  );
  if (Number(accountInstitutionIdx?.[0]?.cnt || 0) === 0) {
    await connection.query(
      `ALTER TABLE CompanyFinanceAccount
         ADD INDEX idx_company_finance_account_institution (companyUniqueId, institutionUniqueId, accountNumber)`,
    );
  }

  const { financeInstitutions } = require("../../Utils/ListOfSeedData");
  const {
    ensureFinanceInstitutions,
  } = require("../CompanyFinance/companyFinanceAccounts.service");
  await ensureFinanceInstitutions(connection, financeInstitutions);
  await addColumn(
    "CompanyIncome",
    "supporterPayoutStatus",
    "ENUM('PENDING','PAID') NOT NULL DEFAULT 'PENDING'",
  );
  await addColumn("CompanyIncome", "supporterPayoutPaidAt", "DATETIME NULL");
  await addColumn(
    "CompanyIncome",
    "supporterPayoutReference",
    "VARCHAR(120) NULL",
  );
  await addColumn(
    "CompanyBalancePosting",
    "accountUniqueId",
    "VARCHAR(36) NULL",
  );
  await addColumn(
    "CompanyBalancePosting",
    "openingBalance",
    "DECIMAL(14,2) NOT NULL DEFAULT 0.00",
  );
  await addColumn(
    "CompanyBalancePosting",
    "closingBalance",
    "DECIMAL(14,2) NOT NULL DEFAULT 0.00",
  );

  const [postingCols] = await connection.query(
    `SELECT column_type AS columnType FROM information_schema.columns
      WHERE table_schema = ? AND table_name = 'CompanyBalancePosting'
        AND column_name = 'sourceType'`,
    [dbName],
  );
  const sourceType = String(postingCols?.[0]?.columnType || "");
  if (sourceType && !sourceType.includes("OPENING")) {
    await connection.query(
      `ALTER TABLE CompanyBalancePosting
         MODIFY COLUMN sourceType ENUM('INCOME','EXPENSE','REVERSAL','OPENING','TRANSFER') NOT NULL`,
    );
    logger.info("Migration: extended CompanyBalancePosting.sourceType");
  }

  const [postingIdx] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.statistics
      WHERE table_schema = ? AND table_name = 'CompanyBalancePosting'
        AND index_name = 'idx_company_balance_posting_account'`,
    [dbName],
  );
  if (Number(postingIdx?.[0]?.cnt || 0) === 0) {
    await connection.query(
      `ALTER TABLE CompanyBalancePosting
         ADD INDEX idx_company_balance_posting_account (accountUniqueId)`,
    );
  }

  // Backfill accountUniqueId on legacy expenses/incomes so they point at the
  // company's default account.
  await connection.query(
    `UPDATE CompanyExpense e
       JOIN (
         SELECT companyUniqueId, MIN(companyFinanceAccountId) AS minId
           FROM CompanyFinanceAccount WHERE isActive = 1 GROUP BY companyUniqueId
       ) a ON a.companyUniqueId = e.companyUniqueId
       JOIN CompanyFinanceAccount acc ON acc.companyFinanceAccountId = a.minId
       SET e.accountUniqueId = acc.accountUniqueId
     WHERE e.accountUniqueId IS NULL`,
  ).catch(() => null);
  await connection.query(
    `UPDATE CompanyIncome i
       JOIN (
         SELECT companyUniqueId, MIN(companyFinanceAccountId) AS minId
           FROM CompanyFinanceAccount WHERE isActive = 1 GROUP BY companyUniqueId
       ) a ON a.companyUniqueId = i.companyUniqueId
       JOIN CompanyFinanceAccount acc ON acc.companyFinanceAccountId = a.minId
       SET i.accountUniqueId = acc.accountUniqueId
     WHERE i.accountUniqueId IS NULL`,
  ).catch(() => null);

  // Backfill one default "Cash" account per company that already has postings.
  const [companies] = await connection.query(
    `SELECT DISTINCT companyUniqueId FROM CompanyBalancePosting
      WHERE accountUniqueId IS NULL`,
  );
  for (const company of companies || []) {
    const [existing] = await connection.query(
      `SELECT accountUniqueId FROM CompanyFinanceAccount
        WHERE companyUniqueId = ? AND isActive = 1
        ORDER BY companyFinanceAccountId ASC LIMIT 1`,
      [company.companyUniqueId],
    );
    const accountUniqueId = existing?.[0]?.accountUniqueId;
    if (!accountUniqueId) {
      // No account exists for this company. Leave postings unlinked rather
      // than create a default "Cash" account.
      continue;
    }
    await connection.query(
      `UPDATE CompanyBalancePosting SET accountUniqueId = ?
        WHERE companyUniqueId = ? AND accountUniqueId IS NULL`,
      [accountUniqueId, company.companyUniqueId],
    );
  }
};

const runSchemaMigrations = async () => {
  const { database: dbName, ...configWithoutDb } = dbConfig;
  const adminConnection = await mysql.createConnection({
    ...configWithoutDb,
    multipleStatements: true,
  });

  try {
    await adminConnection.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
    await adminConnection.query(`USE \`${dbName}\``);

    await ensureVehicleStatusDescriptionColumn(adminConnection);
    await ensureAssignmentStatusColumnRenames(adminConnection);
    await ensureCompanyVehicleApprovalColumns(adminConnection);
    await ensureVehicleOwnershipOwnerModel(adminConnection);
    await ensureCompanyMembershipStatusColumn(adminConnection);
    await ensureCompanyMembershipMultiRole(adminConnection);
    await ensureQueueOrgReferences(adminConnection);
    await ensureBatchCreatedByColumn(adminConnection);
    await ensureDriverQueueNoUniqueVehicleDay(adminConnection);
    await ensureDriverActiveRequestGuard(adminConnection);
    await ensureDeliveryConfirmationColumns(adminConnection);
    await ensureDeliveryConfirmationPhotoAttachedBy(adminConnection);
    await ensureDeliveryConfirmationLiveJourneyKey(adminConnection);
    await ensureCompanyBidRequestBatchColumn(adminConnection);
    await ensureDeliveryConfirmationDriverSignatureColumn(adminConnection);
    await ensureSchemaColumnCompleteness(adminConnection);
    await ensureUserDepositExternalTransactionId(adminConnection);
    await ensureUnifiedPaymentOwnerColumns(adminConnection);
    await ensureDriverQueueHistorySnapshotShape(adminConnection);
    await ensureNoLegacyShipperRequestBatchId(adminConnection);
    await ensureSchemaEnums(adminConnection);
    await ensureDriverQueueStatusJourneyMapInt(adminConnection);
    await ensureOtpIssuanceThrottleTable(adminConnection);
    await ensureSessionRefreshTokenColumn(adminConnection);
    await ensureCompanyStatusTables(adminConnection);
    await ensureJobReciteEimsColumns(adminConnection);
    await ensureJourneyReceiptIssuedColumn(adminConnection);
    await backfillOffPlatformJourneyReceipts(adminConnection);
    await ensureJobReciteIncomeLinkColumn(adminConnection);
    await ensureCompanyFinanceTables(adminConnection);
    await ensureCompanyIncomeCommissionTable(adminConnection);
    await ensureTaxRateTable(adminConnection);
    await ensureCompanyVehicleLocationTables(adminConnection);
    await adminConnection.query(companyBalancePostingDdl);
    await ensureCompanyFinanceExtensions(adminConnection);
    // Drop the redundant daily snapshot table from the earlier iteration if it
    // was already created on an existing deployment.
    await adminConnection.query(`DROP TABLE IF EXISTS CompanyDailyBalance`);
    const [[statusActor]] = await adminConnection.query(
      `SELECT userUniqueId FROM Users ORDER BY userId LIMIT 1`,
    );
    if (statusActor) {
      await seedCompanyStatuses(adminConnection, statusActor.userUniqueId);
      const {
        initializeMissingCompanyStatuses,
      } = require("../CompanyStatus.service");
      await initializeMissingCompanyStatuses(statusActor.userUniqueId);
    }

    logger.info("Schema migrations completed");
    return { message: "Schema migrations completed", data: null };
  } finally {
    await adminConnection.end();
  }
};

/**
 * Decide whether `createTable()` should install the predefined seed dataset.
 * Tri-state `installSeeds`:
 *   undefined -> install only when this call created the database (fresh install)
 *   true      -> always install (`npm run db:create`)
 *   false     -> never install
 */
const shouldInstallSeedsForCreateTable = (installSeeds, databaseIsNew) =>
  installSeeds === undefined ? Boolean(databaseIsNew) : Boolean(installSeeds);

const createTable = async ({ installSeeds } = {}) => {
  // Connect WITHOUT specifying the database so we can create it if it doesn't exist.
  const { database: dbName, ...configWithoutDb } = dbConfig;
  const adminConnection = await mysql.createConnection({
    ...configWithoutDb,
    multipleStatements: true,
  });
  let databaseIsNew = false;
  try {
    // Detect a brand-new database before CREATE DATABASE turns it into an
    // existing one. A fresh install also installs the full predefined dataset
    // (same data as POST /api/admin/installPreDefinedData); an existing
    // deployment is left alone so startup stays fast and repeatable.
    const [existingSchema] = await adminConnection.query(
      "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?",
      [dbName],
    );
    databaseIsNew = existingSchema.length === 0;

    // Create the database if it doesn't already exist
    await adminConnection.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
    logger.info(`Database '${dbName}' ensured (created if not existed)`);

    // Select the database before running the schema DDL
    await adminConnection.query(`USE \`${dbName}\``);

    // Run the full schema (all CREATE TABLE IF NOT EXISTS statements)
    await adminConnection.query(sqlQuery);
    await ensureCompanyStatusTables(adminConnection);

    // Create the audit-history tables (one snapshot table per tracked entity)
    await adminConnection.query(historyTablesDdl);

    // No ad-hoc ALTER/rebuild migrations here. `createTable()` only creates a
    // fresh database from the current schema slices; existing deployments run
    // the idempotent migrations explicitly via `npm run db:migrate`. Running
    // schema changes implicitly at process startup made deploys race and let an
    // unauthenticated HTTP endpoint mutate production DDL.
  } finally {
    await adminConnection.end();
  }

  // Insert Super Admin user(s) first (minimal Users rows) to use as createdBy
  // for seeding. Every configured SUPER_ADMIN phone gets a row so a deployment
  // with multiple super admins has valid userUniqueId references for the FK
  // columns used while seeding Statuses/Roles below.
  const superAdminFullNames = (Config.SUPER_ADMIN.FULL_NAME || "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const superAdminEmails = (Config.SUPER_ADMIN.EMAIL || "")
    .split(",")
    .map((email) => email.trim())
    .filter(Boolean);
  const superAdminPhones = Config.SUPER_ADMIN.PHONES;

  if (superAdminPhones.length === 0) {
    logger.error(
      "createTables: SUPER_ADMIN.PHONES empty — cannot bootstrap super admin, aborting startup",
    );
    throw new Error("SUPER_ADMIN_PHONES / SUPER_ADMIN_PHONE is not configured");
  }

  let effectiveSuperAdminId = null;
  for (let index = 0; index < superAdminPhones.length; index += 1) {
    const superAdminId = uuidv4();
    const superAdminPhone = superAdminPhones[index];
    const superAdminFullName = superAdminFullNames[index] || "Supper Admin";
    const superAdminEmail =
      superAdminEmails[index] || getPlaceholderEmail(superAdminPhone);
    await pool.query(
      `INSERT INTO Users (userUniqueId, fullName, phoneNumber, email, userCreatedAt, userCreatedBy)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE fullName=VALUES(fullName), phoneNumber=VALUES(phoneNumber), email=VALUES(email)`,
      [
        superAdminId,
        superAdminFullName,
        superAdminPhone,
        superAdminEmail,
        currentDate(),
        superAdminId,
      ],
    );
    // Resolve the actual super admin userUniqueId in DB (handles duplicates on phone/email)
    const [superRows] = await pool.query(
      `SELECT userUniqueId FROM Users WHERE email = ? OR phoneNumber = ? LIMIT 1`,
      [superAdminEmail, superAdminPhone],
    );
    if (index === 0) {
      effectiveSuperAdminId = superRows?.[0]?.userUniqueId || superAdminId;
    }
  }

  if (!effectiveSuperAdminId) {
    logger.error(
      "createTables: could not resolve a super admin userUniqueId, aborting startup",
    );
    throw new Error("Failed to bootstrap super admin user");
  }
  await ensureCredentialForUser({
    userUniqueId: effectiveSuperAdminId,
    rawPassword: Config.SUPER_ADMIN.TEMP_PASSWORD,
  });
  const adminUser = {
    userUniqueId: effectiveSuperAdminId,
  };
  const companyStatusConnection = await pool.getConnection();
  try {
    await seedCompanyStatuses(companyStatusConnection, adminUser.userUniqueId);
  } finally {
    companyStatusConnection.release();
  }
  const {
    initializeMissingCompanyStatuses,
  } = require("../CompanyStatus.service");
  await initializeMissingCompanyStatuses(adminUser.userUniqueId);

  // Seed Statuses first to satisfy FK constraints for UserRoleStatusCurrent
  const isSeedSkip = (error) => {
    const message = error?.message || "";
    return /already exists|duplicate entry/i.test(message);
  };
  for (const status of statusList) {
    try {
      await createStatus({
        ...status,
        user: adminUser,
      });
    } catch (error) {
      if (!isSeedSkip(error)) {
        logger.error(`Error seeding status ${status.statusName}:`, error);
      }
    }
  }

  // Seed Roles to satisfy FK constraints for UserRole
  for (const role of roleList) {
    try {
      await createRole({
        ...role,
        user: adminUser,
      });
    } catch (error) {
      if (!isSeedSkip(error)) {
        logger.error(`Error seeding role ${role.roleName}:`, error);
      }
    }
  }

  // Seed VehicleStatusTypes (e.g. for VehicleStatus FK)
  for (const vehicleStatusType of listOfVehicleStatusTypes) {
    try {
      await ensureSeededVehicleStatusType({
        ...vehicleStatusType,
        user: adminUser,
        userUniqueId: adminUser?.userUniqueId,
      });
    } catch (error) {
      if (!isSeedSkip(error)) {
        logger.error(
          `Error seeding vehicle status type ${vehicleStatusType.VehicleStatusTypeName}:`,
          error,
        );
      }
    }
  }

  // Seed CompanyRoles (Required for company creation)
  for (const companyRole of companyRoleList) {
    try {
      await createCompanyRole({
        ...companyRole,
        userUniqueId: effectiveSuperAdminId,
      });
    } catch (error) {
      if (!isSeedSkip(error)) {
        logger.error(
          `Error seeding company role ${companyRole.companyRoleName}:`,
          error,
        );
      }
    }
  }

  // Now create system and super admin users (relies on Roles existing)
  await createUserSystem();

  // installSeeds is tri-state (see shouldInstallSeedsForCreateTable).
  const shouldInstallSeeds = shouldInstallSeedsForCreateTable(
    installSeeds,
    databaseIsNew,
  );

  let seedResult = null;
  if (shouldInstallSeeds) {
    const {
      installPreDefinedDataForUser,
    } = require("./seedData.service");
    logger.info("createTable: installing predefined seed data", {
      databaseIsNew,
      userUniqueId: effectiveSuperAdminId,
    });
    seedResult = await installPreDefinedDataForUser(adminUser);
  }

  return {
    message: shouldInstallSeeds
      ? `Tables created and predefined data installed successfully`
      : `Tables created successfully`,
    data: seedResult?.data ?? null,
  };
};

const dropTable = async (tables) => {
  assertDatabaseWritesAllowed();
  const tableList = Array.isArray(tables) ? tables : [tables];
  try {
    await pool.query(`SET FOREIGN_KEY_CHECKS = 0;`);
    for (const table of tableList) {
      const sqlQuery = `DROP TABLE IF EXISTS \`${table}\`;`;
      await pool.query(sqlQuery);
      const tableExists = await checkTableExists(table);
      if (tableExists) {
        throw new Error(`Table ${table} still exists after drop attempt.`);
      }
    }
    return {
      message: `Table(s) [${tableList.join(", ")}] dropped successfully`,
      data: null,
    };
  } finally {
    await pool.query(`SET FOREIGN_KEY_CHECKS = 1;`);
  }
};

const dropAllTables = async () => {
  assertDatabaseWritesAllowed();
  // Safety guard: dont comment this return block. it will distroy the whole database
  return {
    message: "success",
    data: "All tables dropped successfully",
  };
  // Intentional safety guard above makes the destructive body unreachable.
  // eslint-disable-next-line no-unreachable
  const disableForeignKeyChecks = `SET FOREIGN_KEY_CHECKS = 0;`;
  const enableForeignKeyChecks = `SET FOREIGN_KEY_CHECKS = 1;`;
  const maxRetries = 3;
  try {
    await pool.query(disableForeignKeyChecks);
    const sqlQuery = `SHOW TABLES`;
    const [tables] = await pool.query(sqlQuery);
    const tableNames = tables.map((table) => Object.values(table)[0]);
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const remainingTables = [];
      for (const tableName of tableNames) {
        const sqlToDropTable = `DROP TABLE IF EXISTS \`${tableName}\``;
        try {
          await pool.query(sqlToDropTable);
          logger.info(`Table dropped: ${tableName}`);
        } catch (error) {
          if (error.code === "ER_ROW_IS_REFERENCED_2") {
            remainingTables.push(tableName);
            logger.warn(`Table referenced, skipping for now: ${tableName}`);
          } else {
            logger.error(`Error dropping table ${tableName}: ${error.message}`);
          }
        }
      }
      if (remainingTables.length === 0) {
        logger.info("All tables dropped successfully");
        break;
      }
      if (attempt === maxRetries && remainingTables.length > 0) {
        throw new AppError(
          "Failed to drop all tables after 3 attempts",
          AppError.INTERNAL_SERVER_ERROR,
        );
      }
    }
    return {
      message: "All tables dropped",
      data: null,
    };
  } finally {
    await pool.query(enableForeignKeyChecks);
  }
};

const updateTable = async (tableName, updateData) => {
  assertDatabaseWritesAllowed();
  const { columnName, columnType, defaultValue, foreignKey } = updateData;

  // 1. Add the column itself
  const addColumnSql = `ALTER TABLE \`${tableName}\` ADD COLUMN \`${columnName}\` ${columnType} DEFAULT ${defaultValue}`;
  await pool.query(addColumnSql);

  /**
   * 2. Optionally add a Foreign Key constraint.
   * We run this as a SEPARATE ALTER TABLE because MySQL does not allow
   * ADD COLUMN and ADD FOREIGN KEY in a single statement reliably.
   *
   * Expected foreignKey shape:
   * {
   *   "references": {
   *     "table": "CompanyBidRequest",
   *     "column": "companyBidRequestUniqueId"
   *   }
   * }
   * Note: the FK column is always the same as columnName — no need to repeat it.
   */
  if (foreignKey && foreignKey.references) {
    const { references } = foreignKey;
    const constraintName = `fk_${tableName}_${columnName}`.substring(0, 64); // eslint-disable-line no-magic-numbers -- MySQL identifier max length
    const addFkSql = `ALTER TABLE \`${tableName}\`
      ADD CONSTRAINT \`${constraintName}\`
      FOREIGN KEY (\`${columnName}\`)
      REFERENCES \`${references.table}\` (\`${references.column}\`)`;
    await pool.query(addFkSql);
  }
  return {
    message: `Table ${tableName} updated successfully${foreignKey ? ` with FK on ${columnName}` : ""}`,
    data: null,
  };
};

const checkTableExists = async (tableName) => {
  const sqlQuery = `
    SELECT COUNT(*) AS tableExists 
    FROM information_schema.tables 
    WHERE table_schema = DATABASE() 
    AND table_name = ?;
  `;
  const [rows] = await pool.query(sqlQuery, [tableName]);
  return rows[0].tableExists > 0;
};

module.exports = {
  createTable,
  shouldInstallSeedsForCreateTable,
  runSchemaMigrations,
  dropTable,
  dropAllTables,
  updateTable,
  checkTableExists,
  ensureDriverActiveRequestGuard,
  ensureAssignmentStatusColumnRenames,
  ensureCompanyVehicleApprovalColumns,
  ensureCompanyMembershipStatusColumn,
  ensureCompanyMembershipMultiRole,
  ensureDeliveryConfirmationColumns,
  ensureDeliveryConfirmationPhotoAttachedBy,
  ensureCompanyBidRequestBatchColumn,
  ensureDeliveryConfirmationDriverSignatureColumn,
  ensureSchemaColumnCompleteness,
  ensureUserDepositExternalTransactionId,
  ensureUnifiedPaymentOwnerColumns,
  ensureNoLegacyShipperRequestBatchId,
  ensureOtpIssuanceThrottleTable,
  ensureSessionRefreshTokenColumn,
  ensureCompanyStatusTables,
  ensureJobReciteEimsColumns,
  ensureSchemaEnums,
  ensureDriverQueueStatusJourneyMapInt,
  ensureDriverQueueHistorySnapshotShape,
  DELIVERY_CONFIRMATION_COLUMNS,
};
