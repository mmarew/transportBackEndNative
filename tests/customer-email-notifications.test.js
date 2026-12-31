"use strict";

jest.mock("dotenv", () => ({ config: jest.fn() }));
jest.mock("../Utils/emailSender", () => ({ sendEmail: jest.fn() }));
jest.mock("../Services/CompanyHelper.service", () => ({
  db: jest.fn(),
}));

const fs = require("fs");
const path = require("path");
const { journeyStatusMap } = require("../Utils/ListOfSeedData");

const readSource = (relativePath) =>
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- tests directory
  fs.readFileSync(path.join(__dirname, "..", relativePath), "utf8");

function loadNotifications() {
  jest.resetModules();
  const sendEmail = require("../Utils/emailSender").sendEmail;
  sendEmail.mockResolvedValue({ status: "success", message: "Email sent successfully" });
  return {
    helper: require("../Utils/CustomerEmailNotifications"),
    sendEmail,
    db: require("../Services/CompanyHelper.service").db,
  };
}

describe("customer email notifications", () => {
  test("rejects malformed and generated placeholder addresses", () => {
    const { helper } = loadNotifications();
    expect(helper.isDeliverableEmail("customer@gmail.com")).toBe(true);
    expect(helper.isDeliverableEmail("251911122233@dynamics.com")).toBe(false);
    expect(helper.isDeliverableEmail("shipper@shipper.com")).toBe(false);
    expect(helper.isDeliverableEmail("system@system.com")).toBe(false);
    expect(helper.isDeliverableEmail("not-an-email")).toBe(false);
    expect(helper.isDeliverableEmail(null)).toBe(false);
  });

  test("sends tracking email to the shipper on a milestone status", async () => {
    const { helper, sendEmail: send, db: connection } = loadNotifications();
    connection.mockReturnValue({
      query: jest.fn().mockResolvedValue([[{ email: "shipper@example.com" }]]),
    });

    const result = await helper.sendTrackingStatusEmail({
      shipperRequestUniqueId: "sr-1",
      journeyUniqueId: "journey-1",
      journeyStatusId: journeyStatusMap.journeyStarted,
      message: "Goods are on the way",
    });

    expect(result.status).toBe("success");
    expect(connection().query).toHaveBeenCalledWith(
      expect.stringContaining("FROM ShipperRequest sr"),
      ["sr-1"],
    );
    expect(send).toHaveBeenCalledWith(
      "shipper@example.com",
      expect.stringMatching(/tracking update/i),
      expect.stringContaining("In transit"),
      expect.stringContaining("In transit"),
    );
  });

  test("skips non-milestone statuses and placeholder shipper emails", async () => {
    const { helper, sendEmail: send, db: connection } = loadNotifications();
    connection.mockReturnValue({
      query: jest.fn().mockResolvedValue([[{ email: "251911122233@dynamics.com" }]]),
    });

    const skippedStatus = await helper.sendTrackingStatusEmail({
      shipperRequestUniqueId: "sr-1",
      journeyUniqueId: "journey-1",
      journeyStatusId: 999,
    });
    expect(skippedStatus.status).toBe("skipped");

    const placeholder = await helper.sendTrackingStatusEmail({
      shipperRequestUniqueId: "sr-1",
      journeyUniqueId: "journey-1",
      journeyStatusId: journeyStatusMap.journeyCompleted,
    });
    expect(placeholder.status).toBe("skipped");
    expect(send).not.toHaveBeenCalled();
  });

  test("sends invoice email using the receipt customer snapshot", async () => {
    const { helper, sendEmail: send } = loadNotifications();
    const result = await helper.sendReceiptInvoiceEmail({
      jobReciteUniqueId: "rec-1",
      receiptNumber: "001",
      netAmount: 500000,
      vatAmount: 0,
      totalAmount: 500000,
      currency: "ETB",
      customerSnapshot: {
        companyEmail: "buyer@example.com",
        companyName: "Yegna Helm Transport",
      },
      issuerSnapshot: { issuerName: "Dynamics Transport" },
      serviceSnapshot: { originPlace: "Addis Ababa", destinationPlace: "Bahir Dar" },
    });
    expect(result.status).toBe("success");
    expect(send).toHaveBeenCalledWith(
      "buyer@example.com",
      expect.stringContaining("001"),
      expect.stringContaining("ETB 500,000.00"),
      expect.stringContaining("Addis Ababa"),
    );
  });

  test("wire-up: receipt controller and status broadcaster dispatch customer emails", () => {
    expect(readSource("Controllers/Receipts.controller.js")).toContain(
      "sendReceiptInvoiceEmail",
    );
    expect(readSource("Utils/Notifications.js")).toContain("sendTrackingStatusEmail");
    expect(readSource("Controllers/Auth/auth.controller.js")).toContain("sendEmail");
  });
});
