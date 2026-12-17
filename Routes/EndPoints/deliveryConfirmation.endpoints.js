const DELIVERY_CONFIRMATION_ENDPOINTS = {
  CREATE_DELIVERY_CONFIRMATION: "/",
  GET_ALL_DELIVERY_CONFIRMATIONS: "/",
  UPDATE_DELIVERY_CONFIRMATION: "/:deliveryConfirmationUniqueId",
  DELETE_DELIVERY_CONFIRMATION: "/:deliveryConfirmationUniqueId",
  REQUEST_SIGN_OTP: "/:deliveryConfirmationUniqueId/request-sign-otp",
  VERIFY_HASH: "/:deliveryConfirmationUniqueId/verify-hash",
  // Preferred endpoint name for POD/delivery evidence submission.
  SUBMIT_DELIVERY_EVIDENCE: "/deliveryEvidence",
  // Backward-compatible alias. Keep for existing clients.
  SUBMIT_RECEIPT: "/receipt",
};

module.exports = {
  DELIVERY_CONFIRMATION_ENDPOINTS,
};
