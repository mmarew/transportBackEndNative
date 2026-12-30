"use strict";

const { v4: uuidv4 } = require("uuid");
const { pool } = require("../../Middleware/Database.config");
const { transactionStorage } = require("../../Utils/TransactionContext");
const { currentDate } = require("../../Utils/CurrentDate");
const AppError = require("../../Utils/AppError");
const { roundMoney } = require("./companyFinance.math");
const { applyCompanyBalancePosting, toEatDate } = require("./companyBalancePosting.service");
const { logFinanceAudit } = require("./companyFinanceControl.service");

const db = () => transactionStorage.getStore() || pool;

const lazyFinance = () => require("./companyFinance.service");

const ACCOUNT_TYPES = ["CASH", "BANK", "MOBILE_MONEY", "OTHER"];
const INSTITUTION_ACCOUNT_TYPES = ["BANK", "MOBILE_MONEY"];

const formatInstitution = (row) => ({
  institutionUniqueId: row.institutionUniqueId,
  institutionName: row.institutionName,
  shortCode: row.shortCode || null,
  institutionType: row.institutionType,
  isActive: Number(row.isActive) === 1,
});

/** Insert missing seed institutions. Safe to run many times. */
const ensureFinanceInstitutions = async (executor = db(), list = []) => {
  const inserted = [];
  for (const item of list) {
    const [existing] = await executor.query(
      `SELECT institutionUniqueId FROM FinanceInstitution WHERE shortCode = ? LIMIT 1`,
      [item.shortCode],
    );
    if (existing?.length) continue;
    const institutionUniqueId = uuidv4();
    await executor.query(
      `INSERT INTO FinanceInstitution
         (institutionUniqueId, institutionName, shortCode, institutionType, isActive, createdAt)
       VALUES (?, ?, ?, ?, 1, ?)`,
      [
        institutionUniqueId,
        String(item.institutionName).trim().slice(0, 120),
        String(item.shortCode).trim().slice(0, 30),
        item.institutionType,
        currentDate(),
      ],
    );
    inserted.push(institutionUniqueId);
  }
  return inserted;
};

const formatAccount = (row) => ({
  accountUniqueId: row.accountUniqueId,
  companyUniqueId: row.companyUniqueId,
  accountName: row.accountName,
  accountNumber: row.accountNumber || null,
  institutionUniqueId: row.institutionUniqueId || null,
  institutionName: row.institutionName || null,
  institutionShortCode: row.institutionShortCode || null,
  institutionType: row.institutionType || null,
  accountType: row.accountType,
  isActive: Number(row.isActive) === 1,
  balance: roundMoney(row.balance),
  openingBalance: roundMoney(row.openingBalance),
  openingDate: row.openingDate || null,
  createdAt: row.createdAt || null,
  updatedAt: row.updatedAt || null,
  currency: "ETB",
});

const getAccountRow = async (accountUniqueId, companyUniqueId) => {
  const [rows] = await db().query(
    `SELECT * FROM CompanyFinanceAccount
      WHERE accountUniqueId = ? AND companyUniqueId = ? AND isActive = 1 LIMIT 1`,
    [accountUniqueId, companyUniqueId],
  );
  return rows?.[0] || null;
};

const getAccountBalance = async (accountUniqueId, companyUniqueId, executor = db()) => {
  const [rows] = await executor.query(
    `SELECT COALESCE(SUM(amount), 0) AS balance FROM CompanyBalancePosting
      WHERE companyUniqueId = ? AND accountUniqueId = ?`,
    [companyUniqueId, accountUniqueId],
  );
  return roundMoney(rows?.[0]?.balance);
};

const getAccountOpeningPosting = async (accountUniqueId, companyUniqueId) => {
  const [rows] = await db().query(
    `SELECT companyBalancePostingUniqueId, amount, sourceDate, balanceDate,
            description
       FROM CompanyBalancePosting
      WHERE companyUniqueId = ? AND accountUniqueId = ?
        AND sourceType = 'OPENING' AND sourceUniqueId = ?
      LIMIT 1`,
    [companyUniqueId, accountUniqueId, `${accountUniqueId}:opening`],
  );
  return rows?.[0] || null;
};

/** Recompute running opening/closing balances for all company postings. */
const recalculateCompanyBalancePostings = async (companyUniqueId) => {
  const [rows] = await db().query(
    `SELECT companyBalancePostingUniqueId, amount, openingBalance, closingBalance
       FROM CompanyBalancePosting
      WHERE companyUniqueId = ?
      ORDER BY companyBalancePostingId ASC`,
    [companyUniqueId],
  );
  let running = 0;
  for (const row of rows) {
    const opening = roundMoney(running);
    const closing = roundMoney(opening + Number(row.amount || 0));
    if (
      roundMoney(row.openingBalance) !== opening ||
      roundMoney(row.closingBalance) !== closing
    ) {
      await db().query(
        `UPDATE CompanyBalancePosting
            SET openingBalance = ?, closingBalance = ?
          WHERE companyBalancePostingUniqueId = ?`,
        [opening, closing, row.companyBalancePostingUniqueId],
      );
    }
    running = closing;
  }
};

const listInstitutions = async (filters = {}) => {
  const type = filters.type ? String(filters.type).trim().toUpperCase() : null;
  const params = [];
  let sql = `SELECT institutionUniqueId, institutionName, shortCode, institutionType, isActive
               FROM FinanceInstitution
              WHERE isActive = 1`;
  if (type) {
    sql += ` AND institutionType = ?`;
    params.push(type);
  }
  sql += ` ORDER BY FIELD(institutionType, 'BANK', 'MOBILE_MONEY'), institutionName ASC`;
  const [rows] = await db().query(sql, params);
  return { message: "success", data: rows.map(formatInstitution) };
};

const listAccounts = async (filters = {}, user) => {
  const finance = lazyFinance();
  const companyUniqueId = await finance.resolveCompanyUniqueIdForUser(
    user,
    filters.companyUniqueId,
  );
  const [rows] = await db().query(
    `SELECT a.*,
            fi.institutionName AS institutionName,
            fi.shortCode AS institutionShortCode,
            fi.institutionType AS institutionType,
            COALESCE((SELECT SUM(p.amount) FROM CompanyBalancePosting p
                       WHERE p.companyUniqueId = a.companyUniqueId
                         AND p.accountUniqueId = a.accountUniqueId), 0) AS balance,
            COALESCE((SELECT p.amount FROM CompanyBalancePosting p
                       WHERE p.companyUniqueId = a.companyUniqueId
                         AND p.accountUniqueId = a.accountUniqueId
                         AND p.sourceType = 'OPENING'
                       ORDER BY p.companyBalancePostingId DESC LIMIT 1), 0) AS openingBalance,
            (SELECT p.sourceDate FROM CompanyBalancePosting p
              WHERE p.companyUniqueId = a.companyUniqueId
                AND p.accountUniqueId = a.accountUniqueId
                AND p.sourceType = 'OPENING'
              ORDER BY p.companyBalancePostingId DESC LIMIT 1) AS openingDate
       FROM CompanyFinanceAccount a
       LEFT JOIN FinanceInstitution fi
         ON fi.institutionUniqueId = a.institutionUniqueId
      WHERE a.companyUniqueId = ? AND a.isActive = 1
      ORDER BY a.companyFinanceAccountId ASC`,
    [companyUniqueId],
  );
  return { message: "success", data: rows.map(formatAccount) };
};

const createAccount = async (body = {}, user) => {
  const finance = lazyFinance();
  const companyUniqueId = await finance.resolveCompanyUniqueIdForUser(
    user,
    body.companyUniqueId,
    { requireManager: true },
  );
  const accountName = String(body.accountName || "").trim();
  if (!accountName) {
    throw new AppError("Account name is required", AppError.BAD_REQUEST);
  }
  const accountNumberText = body.accountNumber
    ? String(body.accountNumber).trim().replace(/\s+/g, "").slice(0, 64)
    : "";
  const accountNumber = accountNumberText || null;
  const accountType = String(body.accountType || "CASH").toUpperCase();
  if (!ACCOUNT_TYPES.includes(accountType)) {
    throw new AppError("Invalid account type", AppError.BAD_REQUEST);
  }

  let institution = null;
  if (accountType !== "CASH" && body.institutionUniqueId) {
    const [instRows] = await db().query(
      `SELECT * FROM FinanceInstitution
        WHERE institutionUniqueId = ? AND isActive = 1 LIMIT 1`,
      [body.institutionUniqueId],
    );
    institution = instRows?.[0] || null;
    if (!institution) {
      throw new AppError("Institution not found", AppError.BAD_REQUEST);
    }
  }
  if (INSTITUTION_ACCOUNT_TYPES.includes(accountType)) {
    if (!institution) {
      throw new AppError(
        accountType === "BANK"
          ? "Select a bank for this account"
          : "Select a mobile money provider for this account",
        AppError.BAD_REQUEST,
      );
    }
    if (institution.institutionType !== accountType) {
      throw new AppError(
        accountType === "BANK"
          ? "The selected institution is not a bank"
          : "The selected institution is not a mobile money provider",
        AppError.BAD_REQUEST,
      );
    }
    if (!accountNumber) {
      throw new AppError("Account number is required", AppError.BAD_REQUEST);
    }
  }
  const institutionUniqueId = institution ? institution.institutionUniqueId : null;

  const [duplicate] = await db().query(
    `SELECT companyFinanceAccountId FROM CompanyFinanceAccount
      WHERE companyUniqueId = ? AND LOWER(accountName) = LOWER(?) AND isActive = 1
      LIMIT 1`,
    [companyUniqueId, accountName],
  );
  if (duplicate?.length) {
    throw new AppError("An account with this name already exists", AppError.BAD_REQUEST);
  }

  if (accountNumber && institution) {
    const [duplicateNumber] = await db().query(
      `SELECT companyFinanceAccountId FROM CompanyFinanceAccount
        WHERE companyUniqueId = ? AND institutionUniqueId = ?
          AND LOWER(accountNumber) = LOWER(?) AND isActive = 1
        LIMIT 1`,
      [companyUniqueId, institutionUniqueId, accountNumber],
    );
    if (duplicateNumber?.length) {
      throw new AppError(
        `Account number ${accountNumber} already exists in ${institution.institutionName}`,
        AppError.BAD_REQUEST,
      );
    }
  }

  const accountUniqueId = uuidv4();
  const now = currentDate();
  await db().query(
    `INSERT INTO CompanyFinanceAccount
       (accountUniqueId, companyUniqueId, accountName, accountNumber, institutionUniqueId,
        accountType, isActive, createdBy, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    [
      accountUniqueId,
      companyUniqueId,
      accountName.slice(0, 100),
      accountNumber,
      institutionUniqueId,
      accountType,
      user?.userUniqueId || null,
      now,
    ],
  );

  const openingBalance = roundMoney(body.openingBalance || 0);
  const openingDate =
    openingBalance > 0 ? toEatDate(body.openingDate || now) : null;
  if (openingBalance > 0) {
    await applyCompanyBalancePosting({
      companyUniqueId,
      sourceType: "OPENING",
      sourceUniqueId: `${accountUniqueId}:opening`,
      amount: openingBalance,
      eventDate: openingDate,
      description: `Opening balance: ${accountName}`,
      accountUniqueId,
    });
  }

  await logFinanceAudit({
    companyUniqueId,
    action: "ACCOUNT_CREATED",
    entityType: "ACCOUNT",
    entityUniqueId: accountUniqueId,
    actorUserUniqueId: user?.userUniqueId,
    newValues: { accountName, accountNumber, institutionUniqueId, accountType, openingBalance, openingDate },
  });

  const balance = await getAccountBalance(accountUniqueId, companyUniqueId);
  const [rows] = await db().query(
    `SELECT a.*,
            fi.institutionName AS institutionName,
            fi.shortCode AS institutionShortCode,
            fi.institutionType AS institutionType
       FROM CompanyFinanceAccount a
       LEFT JOIN FinanceInstitution fi
         ON fi.institutionUniqueId = a.institutionUniqueId
      WHERE a.accountUniqueId = ? LIMIT 1`,
    [accountUniqueId],
  );
  return {
    message: "Finance account created",
    data: formatAccount({
      ...(rows?.[0] || {}),
      balance,
      openingBalance,
      openingDate,
    }),
  };
};

const listTransfers = async (filters = {}, user) => {
  const finance = lazyFinance();
  const companyUniqueId = await finance.resolveCompanyUniqueIdForUser(
    user,
    filters.companyUniqueId,
  );
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
  const offset = (page - 1) * limit;
  const [countRows] = await db().query(
    `SELECT COUNT(*) AS total FROM CompanyFinanceTransfer
      WHERE companyUniqueId = ?`,
    [companyUniqueId],
  );
  const [rows] = await db().query(
    `SELECT t.*,
            fa.accountName AS fromAccountName,
            ta.accountName AS toAccountName,
            COALESCE(NULLIF(u.fullName, ''), u.phoneNumber) AS createdByName
       FROM CompanyFinanceTransfer t
       JOIN CompanyFinanceAccount fa ON fa.accountUniqueId = t.fromAccountUniqueId
       JOIN CompanyFinanceAccount ta ON ta.accountUniqueId = t.toAccountUniqueId
       LEFT JOIN Users u ON u.userUniqueId = t.createdBy
      WHERE t.companyUniqueId = ?
      ORDER BY t.transferDate DESC, t.companyFinanceTransferId DESC
      LIMIT ? OFFSET ?`,
    [companyUniqueId, limit, offset],
  );
  return {
    message: "success",
    data: rows.map((row) => ({
      ...row,
      amount: roundMoney(row.amount),
    })),
    pagination: { page, limit, total: Number(countRows?.[0]?.total || 0) },
  };
};

const createTransfer = async (body = {}, user) => {
  const finance = lazyFinance();
  const companyUniqueId = await finance.resolveCompanyUniqueIdForUser(
    user,
    body.companyUniqueId,
    { requireManager: true },
  );
  const fromAccountUniqueId = body.fromAccountUniqueId;
  const toAccountUniqueId = body.toAccountUniqueId;
  if (!fromAccountUniqueId || !toAccountUniqueId) {
    throw new AppError("Source and destination accounts are required", AppError.BAD_REQUEST);
  }
  if (fromAccountUniqueId === toAccountUniqueId) {
    throw new AppError("Choose two different accounts for a transfer", AppError.BAD_REQUEST);
  }
  const fromAccount = await getAccountRow(fromAccountUniqueId, companyUniqueId);
  const toAccount = await getAccountRow(toAccountUniqueId, companyUniqueId);
  if (!fromAccount || !toAccount) {
    throw new AppError("Finance account not found", AppError.NOT_FOUND);
  }
  const amount = roundMoney(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError("Transfer amount must be greater than zero", AppError.BAD_REQUEST);
  }
  const fromBalance = await getAccountBalance(fromAccountUniqueId, companyUniqueId);
  if (fromBalance < amount) {
    throw new AppError(
      `Insufficient balance in ${fromAccount.accountName}`,
      AppError.BAD_REQUEST,
    );
  }
  const transferUniqueId = uuidv4();
  const transferDate = toEatDate(body.transferDate || new Date());
  const now = currentDate();
  await db().query(
    `INSERT INTO CompanyFinanceTransfer
       (transferUniqueId, companyUniqueId, fromAccountUniqueId, toAccountUniqueId,
        amount, transferDate, reference, note, createdBy, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      transferUniqueId,
      companyUniqueId,
      fromAccountUniqueId,
      toAccountUniqueId,
      amount,
      transferDate,
      body.reference ? String(body.reference).slice(0, 120) : null,
      body.note ? String(body.note).slice(0, 500) : null,
      user?.userUniqueId || null,
      now,
    ],
  );
  const label = `${fromAccount.accountName} -> ${toAccount.accountName}`;
  await applyCompanyBalancePosting({
    companyUniqueId,
    sourceType: "TRANSFER",
    sourceUniqueId: `${transferUniqueId}:out`,
    amount: -amount,
    eventDate: transferDate,
    description: `Transfer out: ${label}`,
    accountUniqueId: fromAccountUniqueId,
  });
  await applyCompanyBalancePosting({
    companyUniqueId,
    sourceType: "TRANSFER",
    sourceUniqueId: `${transferUniqueId}:in`,
    amount,
    eventDate: transferDate,
    description: `Transfer in: ${label}`,
    accountUniqueId: toAccountUniqueId,
  });
  await logFinanceAudit({
    companyUniqueId,
    action: "ACCOUNT_TRANSFER",
    entityType: "TRANSFER",
    entityUniqueId: transferUniqueId,
    actorUserUniqueId: user?.userUniqueId,
    newValues: {
      fromAccountUniqueId,
      toAccountUniqueId,
      amount,
      transferDate,
      reference: body.reference || null,
    },
  });
  return {
    message: "Transfer recorded",
    data: {
      transferUniqueId,
      companyUniqueId,
      fromAccountUniqueId,
      fromAccountName: fromAccount.accountName,
      toAccountUniqueId,
      toAccountName: toAccount.accountName,
      amount,
      transferDate,
      reference: body.reference || null,
      note: body.note || null,
      createdBy: user?.userUniqueId || null,
      createdAt: now,
    },
  };
};

const loadAccountForManager = async (accountUniqueId, user) => {
  const [rows] = await db().query(
    `SELECT * FROM CompanyFinanceAccount
      WHERE accountUniqueId = ? LIMIT 1`,
    [accountUniqueId],
  );
  const row = rows?.[0] || null;
  if (!row) {
    throw new AppError("Finance account not found", AppError.NOT_FOUND);
  }
  const finance = lazyFinance();
  await finance.resolveCompanyUniqueIdForUser(user, row.companyUniqueId, {
    requireManager: true,
  });
  return row;
};

const assertCanDeactivateAccount = async () => {
  // Accounts are optional. A company may have zero accounts.
};

const updateAccount = async (accountUniqueId, body = {}, user) => {
  const existing = await loadAccountForManager(accountUniqueId, user);
  const companyUniqueId = existing.companyUniqueId;

  const accountName =
    body.accountName !== undefined
      ? String(body.accountName || "").trim()
      : existing.accountName;
  if (!accountName) {
    throw new AppError("Account name is required", AppError.BAD_REQUEST);
  }
  const accountType =
    body.accountType !== undefined
      ? String(body.accountType || "").toUpperCase()
      : existing.accountType;
  if (!ACCOUNT_TYPES.includes(accountType)) {
    throw new AppError("Invalid account type", AppError.BAD_REQUEST);
  }
  if (accountType !== existing.accountType) {
    const [postings] = await db().query(
      `SELECT COUNT(*) AS cnt FROM CompanyBalancePosting
        WHERE companyUniqueId = ? AND accountUniqueId = ?`,
      [companyUniqueId, accountUniqueId],
    );
    if (Number(postings?.[0]?.cnt || 0) > 0) {
      throw new AppError(
        "This account has postings. Its type cannot be changed. Deactivate it and create a new account instead.",
        AppError.BAD_REQUEST,
      );
    }
  }

  let accountNumber;
  if (body.accountNumber !== undefined) {
    const text = body.accountNumber
      ? String(body.accountNumber).trim().replace(/\s+/g, "").slice(0, 64)
      : "";
    accountNumber = text || null;
  } else {
    accountNumber = existing.accountNumber || null;
  }

  let institutionUniqueId = existing.institutionUniqueId || null;
  if (accountType === "CASH") {
    institutionUniqueId = null;
    accountNumber = null;
  } else if (body.institutionUniqueId !== undefined) {
    const requested = body.institutionUniqueId
      ? String(body.institutionUniqueId).trim()
      : "";
    institutionUniqueId = requested || null;
  }

  let institution = null;
  if (institutionUniqueId) {
    const [instRows] = await db().query(
      `SELECT * FROM FinanceInstitution
        WHERE institutionUniqueId = ? AND isActive = 1 LIMIT 1`,
      [institutionUniqueId],
    );
    institution = instRows?.[0] || null;
    if (!institution) {
      throw new AppError("Institution not found", AppError.BAD_REQUEST);
    }
  }
  if (INSTITUTION_ACCOUNT_TYPES.includes(accountType)) {
    if (!institution) {
      throw new AppError(
        accountType === "BANK"
          ? "Select a bank for this account"
          : "Select a mobile money provider for this account",
        AppError.BAD_REQUEST,
      );
    }
    if (institution.institutionType !== accountType) {
      throw new AppError(
        accountType === "BANK"
          ? "The selected institution is not a bank"
          : "The selected institution is not a mobile money provider",
        AppError.BAD_REQUEST,
      );
    }
    if (!accountNumber) {
      throw new AppError("Account number is required", AppError.BAD_REQUEST);
    }
  }
  institutionUniqueId = institution ? institution.institutionUniqueId : null;

  const [duplicateName] = await db().query(
    `SELECT companyFinanceAccountId FROM CompanyFinanceAccount
      WHERE companyUniqueId = ? AND LOWER(accountName) = LOWER(?)
        AND accountUniqueId <> ? AND isActive = 1
      LIMIT 1`,
    [companyUniqueId, accountName, accountUniqueId],
  );
  if (duplicateName?.length) {
    throw new AppError("An account with this name already exists", AppError.BAD_REQUEST);
  }
  if (accountNumber && institution) {
    const [duplicateNumber] = await db().query(
      `SELECT companyFinanceAccountId FROM CompanyFinanceAccount
        WHERE companyUniqueId = ? AND institutionUniqueId = ?
          AND LOWER(accountNumber) = LOWER(?)
          AND accountUniqueId <> ? AND isActive = 1
        LIMIT 1`,
      [companyUniqueId, institutionUniqueId, accountNumber, accountUniqueId],
    );
    if (duplicateNumber?.length) {
      throw new AppError(
        `Account number ${accountNumber} already exists in ${institution.institutionName}`,
        AppError.BAD_REQUEST,
      );
    }
  }

  const isActive =
    body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.isActive;
  if (Number(existing.isActive) === 1 && isActive === 0) {
    await assertCanDeactivateAccount(accountUniqueId, companyUniqueId);
  }

  await db().query(
    `UPDATE CompanyFinanceAccount
        SET accountName = ?, accountNumber = ?, institutionUniqueId = ?,
            accountType = ?, isActive = ?, updatedAt = ?
      WHERE accountUniqueId = ? AND companyUniqueId = ?`,
    [
      accountName.slice(0, 100),
      accountNumber,
      institutionUniqueId,
      accountType,
      isActive,
      currentDate(),
      accountUniqueId,
      companyUniqueId,
    ],
  );

  const existingOpening = await getAccountOpeningPosting(
    accountUniqueId,
    companyUniqueId,
  );
  const hasOpeningUpdate =
    body.openingBalance !== undefined || body.openingDate !== undefined;
  if (hasOpeningUpdate) {
    const nextOpeningBalance =
      body.openingBalance !== undefined
        ? roundMoney(body.openingBalance || 0)
        : roundMoney(existingOpening?.amount || 0);
    const nextOpeningDate = body.openingDate
      ? toEatDate(body.openingDate)
      : existingOpening?.sourceDate ||
        toEatDate(existingOpening?.balanceDate || new Date());
    if (nextOpeningBalance > 0) {
      if (existingOpening) {
        await db().query(
          `UPDATE CompanyBalancePosting
              SET amount = ?, sourceDate = ?, balanceDate = ?, description = ?
            WHERE companyBalancePostingUniqueId = ?`,
          [
            nextOpeningBalance,
            nextOpeningDate,
            nextOpeningDate,
            `Opening balance: ${accountName}`.slice(0, 255),
            existingOpening.companyBalancePostingUniqueId,
          ],
        );
      } else {
        await applyCompanyBalancePosting({
          companyUniqueId,
          sourceType: "OPENING",
          sourceUniqueId: `${accountUniqueId}:opening`,
          amount: nextOpeningBalance,
          eventDate: nextOpeningDate,
          description: `Opening balance: ${accountName}`,
          accountUniqueId,
        });
      }
    } else if (existingOpening) {
      await db().query(
        `DELETE FROM CompanyBalancePosting
          WHERE companyBalancePostingUniqueId = ?`,
        [existingOpening.companyBalancePostingUniqueId],
      );
    }
    await recalculateCompanyBalancePostings(companyUniqueId);
  }

  const openingAfter = await getAccountOpeningPosting(
    accountUniqueId,
    companyUniqueId,
  );

  await logFinanceAudit({
    companyUniqueId,
    action: "ACCOUNT_UPDATED",
    entityType: "ACCOUNT",
    entityUniqueId: accountUniqueId,
    actorUserUniqueId: user?.userUniqueId,
    oldValues: {
      accountName: existing.accountName,
      accountNumber: existing.accountNumber || null,
      institutionUniqueId: existing.institutionUniqueId || null,
      accountType: existing.accountType,
      isActive: Number(existing.isActive) === 1,
      openingBalance: roundMoney(existingOpening?.amount || 0),
      openingDate: existingOpening?.sourceDate || null,
    },
    newValues: {
      accountName,
      accountNumber,
      institutionUniqueId,
      accountType,
      isActive: isActive === 1,
      openingBalance: roundMoney(openingAfter?.amount || 0),
      openingDate: openingAfter?.sourceDate || null,
    },
  });

  const balance = await getAccountBalance(accountUniqueId, companyUniqueId);
  const [rows] = await db().query(
    `SELECT a.*,
            fi.institutionName AS institutionName,
            fi.shortCode AS institutionShortCode,
            fi.institutionType AS institutionType
       FROM CompanyFinanceAccount a
       LEFT JOIN FinanceInstitution fi
         ON fi.institutionUniqueId = a.institutionUniqueId
      WHERE a.accountUniqueId = ? LIMIT 1`,
    [accountUniqueId],
  );
  return {
    message: "Finance account updated",
    data: formatAccount({
      ...(rows?.[0] || {}),
      balance,
      openingBalance: roundMoney(openingAfter?.amount || 0),
      openingDate: openingAfter?.sourceDate || null,
    }),
  };
};

const deleteAccount = async (accountUniqueId, user) => {
  const existing = await loadAccountForManager(accountUniqueId, user);
  const companyUniqueId = existing.companyUniqueId;
  const [postings] = await db().query(
    `SELECT COUNT(*) AS cnt FROM CompanyBalancePosting
      WHERE companyUniqueId = ? AND accountUniqueId = ?`,
    [companyUniqueId, accountUniqueId],
  );
  if (Number(postings?.[0]?.cnt || 0) > 0) {
    throw new AppError(
      "This account has postings. Deactivate it instead of deleting it.",
      AppError.BAD_REQUEST,
    );
  }
  if (Number(existing.isActive) === 1) {
    await assertCanDeactivateAccount(accountUniqueId, companyUniqueId);
  }
  await db().query(
    `DELETE FROM CompanyFinanceAccount
      WHERE accountUniqueId = ? AND companyUniqueId = ?`,
    [accountUniqueId, companyUniqueId],
  );
  await logFinanceAudit({
    companyUniqueId,
    action: "ACCOUNT_DELETED",
    entityType: "ACCOUNT",
    entityUniqueId: accountUniqueId,
    actorUserUniqueId: user?.userUniqueId,
    oldValues: {
      accountName: existing.accountName,
      accountNumber: existing.accountNumber || null,
      institutionUniqueId: existing.institutionUniqueId || null,
      accountType: existing.accountType,
    },
  });
  return {
    message: "Finance account deleted",
    data: { accountUniqueId },
  };
};

module.exports = {
  ensureFinanceInstitutions,
  listInstitutions,
  listAccounts,
  createAccount,
  updateAccount,
  deleteAccount,
  listTransfers,
  createTransfer,
};
