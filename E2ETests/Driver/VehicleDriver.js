const { backendURL, usersData } = require("../constants");
const axios = require("axios");
const fs = require("fs");
const path = require("path");
const { authConfig } = require("../Utils");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");

const createVehicle = async (token) => {
  //get vehicle types first
  if (!token) {
    token = usersData?.driver?.token;
    if (!token) {
      throw new Error("Token is required to create vehicle");
    }
  }
  const config = {
    ...authConfig(token),
  };

  try {
    const vehicleTypes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + "/api/admin/vehicleTypes",
      config,
    ),
    });
    console.log("✅ Success! Vehicle Types:");
    // console.log(vehicleTypes.data);
    const vehicleTypeUniqueId = vehicleTypes.data.data[0].vehicleTypeUniqueId;

    const payload = {
      licensePlate: String(Date.now()).slice(-6),
      color: "white color",
      vehicleTypeUniqueId,
      isDriverOwnerOfVehicle: false,
    };
    console.log("payload", payload);
    // In the future you will extract a valid vehicle type ID from vehicleTypes.data
    // and pass it in this payload instead of {}
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + "/api/user/vehicles/driverUserUniqueId/self",
      payload,
      config,
    ),
    });
    console.log("✅ Success! Vehicle Created:");
    console.log(res.data);
  } catch (error) {
    console.log("❌ Failed to create vehicle.");
    if (error.response) {
      console.log(
        "Server responded with:",
        error.response.data.error?.details || error.response.data,
      );
    } else {
      console.log("Raw Error:", error);
    }
  }
};
const getRequirementOfVehicleDocument = async (token) => {
  const config = {
    ...authConfig(token),
  };

  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + "/api/RoleDocumentRequirements?roleId=9",
      config,
    ),
    });
    console.log("✅ Success! Requirement of Vehicle Document:");
    console.log(res.data);
  } catch (error) {
    console.log("❌ Failed to get requirement of vehicle document.");
    if (error.response) {
      console.log(
        "Server responded with:",
        error.response.data.error?.details || error.response.data,
      );
    } else {
      console.log("Raw Error:", error);
    }
  }
};
const attachVehiclesDocuments = async ({
  token,
  documentType,
  vehicleUniqueId,
}) => {
  const form = new FormData();
  const dummyFilePath = path.join(__dirname, "../dummy.png");
  const fileBuffer = fs.readFileSync(dummyFilePath);

  form.append(
    documentType.uploadedDocumentName,
    new Blob([fileBuffer], { type: "image/png" }),
    "dummy.png",
  );

  form.append(documentType.uploadedDocumentTypeId, documentType.documentTypeId);

  if (documentType.isFileNumberRequired === 1) {
    form.append(documentType.uploadedDocumentFileNumber, "VEH-" + Date.now());
  }

  if (documentType.isExpirationDateRequired === 1) {
    form.append(documentType.uploadedDocumentExpirationDate, "2030-12-31");
  }

  if (documentType.isDescriptionRequired === 1) {
    form.append(
      documentType.uploadedDocumentDescription,
      "Vehicle document dummy description",
    );
  }

  const config = {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  };

  try {
    await axios.post(
      backendURL + `/api/vehicle/attachDocuments/${vehicleUniqueId}`,
      form,
      config,
    );
    console.log(
      `✅ Uploaded Vehicle Document: ${documentType.documentTypeName}`,
    );
  } catch (error) {
    console.log(
      `❌ Failed to upload vehicle document: ${documentType.documentTypeName}`,
    );
    console.log("Error:", error.response?.data?.error || error.message);
  }
};
module.exports = {
  attachVehiclesDocuments,
  getRequirementOfVehicleDocument,
  createVehicle,
};
