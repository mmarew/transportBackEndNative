const { expectSuccess } = require("../../Expect");
const axios = require("axios");
const { assert } = require("../../Assert");
const { v4: uuidv4 } = require("uuid");
const { usersData, backendURL } = require("../../constants");
const { testGetDepositSources } = require("../../Finance/ReferenceData");
const { testGetFinancialInstitutionAccounts } = require("../../Finance/ReferenceData");
const { authConfig } = require("./DriverSubscription");

const getAdminToken = () => {
  const token = usersData.admin?.token || usersData.supperAdmin?.token;
  if (!token) {
    throw new Error(
      "Admin or supperAdmin token is required for admin deposit operations.",
    );
  }
  return token;
};

const approveDriversDeposit = async ({
  userDepositUniqueId,
  updateData = { depositStatus: "approved", acceptRejectReason: "E2E approval" },
} = {}) => {
  if (!userDepositUniqueId) {
    throw new Error("userDepositUniqueId is required to approve a deposit.");
  }

  const token = usersData.admin?.token || usersData.supperAdmin?.token;
  if (!token) {
    throw new Error(
      "Admin or supperAdmin token is required to approve deposits.",
    );
  }

  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(
    `${backendURL}/api/finance/userDeposit/${userDepositUniqueId}`,
    updateData,
    authConfig(token),
  ),
    });
  console.log("✅ Approved driver deposit", userDepositUniqueId);
  return res.data;
};
const getUnAuthorizedDriverDeposits = async () => {
  const token = getAdminToken();

  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(`${backendURL}/api/finance/userDeposit`, {
    ...authConfig(token),
    params: { depositStatus: "requested" },
  }),
    });
  console.log(
    "✅ Fetched unauthorized driver deposits",
    res.data?.data?.length || 0,
  );
  return res.data;
};
const createRandomURL = () => {
  return "www.example.com?depositUUID=" + uuidv4();
};
const createDriverDeposit = async ({
  depositAmount = 150,
  accountUniqueId,
  depositURL = createRandomURL(),
  userType = "driver",
} = {}) => {
  if (!accountUniqueId) {
    throw new Error("accountUniqueId is required to create a deposit.");
  }

  const token = usersData[userType]?.token;
  if (!token) {
    throw new Error("Driver token is required to create a deposit.");
  }

  const depositSourcesData = await testGetDepositSources({});
  const depositSources = depositSourcesData?.data || [];
  if (depositSources.length === 0) {
    throw new Error("No deposit sources available for the driver.");
  }
  const depositSourceUniqueId = depositSources?.[0]?.depositSourceUniqueId;

  const payload = {
    depositAmount,
    accountUniqueId,
    depositURL,
    depositSourceUniqueId,
  };

  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
    `${backendURL}/api/finance/userDeposit`,
    payload,
    authConfig(token),
  ),
    });
  console.log("✅ Created driver deposit", res.data?.data?.userDepositUniqueId);
  return res.data;
};

const getDriverDeposits = async ({
  userType = "driver",
  query = { userUniqueId: "self", depositStatus: "requested,approved" },
  admin = false,
} = {}) => {
  const token = admin ? getAdminToken() : usersData[userType]?.token;
  if (!token) {
    throw new Error(
      admin
        ? "Admin or supperAdmin token is required to fetch admin deposits."
        : "Driver token is required to fetch deposits.",
    );
  }

  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(`${backendURL}/api/finance/userDeposit`, {
    ...authConfig(token),
    params: query,
  }),
    });
  console.log(
    `✅ Fetched driver deposits${admin ? " (admin)" : ""}`,
    res.data?.data?.length || 0,
  );
  return res.data;
};

const updateDriverDeposit = async ({
  userDepositUniqueId,
  updateData,
  userType = "driver",
} = {}) => {
  if (!userDepositUniqueId) {
    throw new Error("userDepositUniqueId is required to update a deposit.");
  }

  // Deposit updates (approve/reject) are admin-gated — a driver token can no
  // longer settle their own deposit.
  const token = usersData.admin?.token || usersData.supperAdmin?.token || usersData[userType]?.token;
  if (!token) {
    throw new Error("Admin or driver token is required to update a deposit.");
  }

  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(
    `${backendURL}/api/finance/userDeposit/${userDepositUniqueId}`,
    updateData,
    authConfig(token),
  ),
    });
  console.log("✅ Updated driver deposit", userDepositUniqueId);
  return res.data;
};

const deleteDriverDeposit = async ({
  userDepositUniqueId,
  userType = "driver",
} = {}) => {
  if (!userDepositUniqueId) {
    throw new Error("userDepositUniqueId is required to delete a deposit.");
  }

  // Deposit deletes (balance reversal) are admin-gated.
  const token = usersData.admin?.token || usersData.supperAdmin?.token || usersData[userType]?.token;
  if (!token) {
    throw new Error("Admin or driver token is required to delete a deposit.");
  }

  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.delete(
    `${backendURL}/api/finance/userDeposit/${userDepositUniqueId}`,
    authConfig(token),
  ),
    });
  console.log("✅ Deleted driver deposit", userDepositUniqueId);
  return res.data;
};

const testDriverDepositFlow = async ({ userType = "driver" } = {}) => {
  console.log("\n✅ ========== DRIVER DEPOSIT FLOW STARTED ==========");

  //   const accountPayload = await createFinancialInstitutionAccount({ userType });
  //   console.log("🚀 ~ testDriverDepositFlow ~ accountPayload:", accountPayload);
  //   const accountUniqueId = accountPayload?.data?.accountUniqueId;
  const financialAccounts = await testGetFinancialInstitutionAccounts({ user: usersData[userType] });
  console.log(
    "🚀 ~ testDriverDepositFlow ~ financialAccounts:",
    financialAccounts,
  );
  const accountUniqueId = financialAccounts?.data?.[0]?.accountUniqueId;
  if (!accountUniqueId) {
    throw new Error(
      "Financial account creation did not return accountUniqueId.",
    );
  }

  const depositPayload = await createDriverDeposit({
    accountUniqueId,
    userType,
  });
  const userDepositUniqueId = depositPayload?.data?.userDepositUniqueId;
  if (!userDepositUniqueId) {
    throw new Error("Deposit creation did not return userDepositUniqueId.");
  }

  await getDriverDeposits({
    admin: true,
    query: { userUniqueId: "self", depositStatus: "requested,approved" },
  });

  await approveDriversDeposit({ userDepositUniqueId });
  //delete drivers deposit to test if delete works
  await deleteDriverDeposit({ userDepositUniqueId, userType });

  console.log("✅ ========== DRIVER DEPOSIT FLOW COMPLETED ==========");
  return { userDepositUniqueId, accountUniqueId };
};

module.exports = {
  approveDriversDeposit,
  getAdminToken,
  createDriverDeposit,
  getDriverDeposits,
  updateDriverDeposit,
  deleteDriverDeposit,
  testDriverDepositFlow,
  getUnAuthorizedDriverDeposits,
};
