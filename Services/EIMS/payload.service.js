"use strict";

const config = require("../../Config/eims.config");

const formatEimsDate = (value) => {
  const d = value ? new Date(value) : new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const dd = pad(d.getUTCDate());
  const mm = pad(d.getUTCMonth() + 1);
  const yyyy = d.getUTCFullYear();
  const hh = pad(d.getUTCHours());
  const mi = pad(d.getUTCMinutes());
  const ss = pad(d.getUTCSeconds());
  if (config.dateFormat === "dd-mm-yyyy") {
    // Legacy Postman sample format: "21-03-2025T00:00:00".
    return `${dd}-${mm}-${yyyy}T${hh}:${mi}:${ss}`;
  }
  // MORDoc: ISO 8601 in GMT+3 -> "yyyy-mm-ddThh:mm:ss.fff+03:00".
  const eat = new Date(d.getTime() + 3 * 60 * 60 * 1000);
  return `${eat.getUTCFullYear()}-${pad(eat.getUTCMonth() + 1)}-${pad(
    eat.getUTCDate(),
  )}T${pad(eat.getUTCHours())}:${pad(eat.getUTCMinutes())}:${pad(
    eat.getUTCSeconds(),
  )}.${String(eat.getUTCMilliseconds()).padStart(3, "0")}+03:00`;
};

const eimsPath = (name) => {
  const prefix = String(config.apiVersion) === "2" ? "/v2" : "/v1";
  const defaults = {
    register: `${prefix}/register`,
    salesReceipt: `${prefix}/receipt/sales`,
    withholdReceipt: `${prefix}/receipt/withholding`,
    verify: `${prefix}/verify`,
    cancel: `${prefix}/cancel`,
  };
  return config[`${name}Path`] || defaults[name];
};

const toMoney = (n) => Number(Number(n || 0).toFixed(2));

const buildSellerDetails = (issuer = {}, taxProfile = {}) => ({
  City: issuer.issuerCity || null,
  Email: issuer.issuerEmail || null,
  HouseNumber: issuer.issuerHouseNumber || null,
  LegalName: issuer.issuerName || taxProfile.issuerName || null,
  Locality: issuer.issuerLocality || null,
  Phone: issuer.issuerPhone || taxProfile.issuerPhone || null,
  Region: issuer.issuerRegion || null,
  SubCity: issuer.issuerSubCity || null,
  Tin: issuer.issuerTin || taxProfile.issuerTin || config.tin || null,
  VatNumber:
    issuer.issuerVatRegistrationNumber ||
    taxProfile.issuerVatRegistrationNumber ||
    null,
  Wereda: issuer.issuerWereda || null,
});

const buildBuyerDetails = (customer = {}) => ({
  City: customer.city || "0",
  Email: customer.companyEmail || null,
  HouseNumber: customer.companyAddress || null,
  IdNumber: customer.tin || null,
  IdType: customer.tin ? "TIN" : null,
  Tin: customer.tin || null,
  LegalName: customer.companyName || "Customer",
  Phone: customer.companyPhone || null,
  Region: customer.region || null,
  Country: customer.country || "ET",
  Zone: customer.zone || null,
  Kebele: customer.kebele || null,
  VatNumber: customer.vatRegistrationNumber || null,
  Wereda: customer.wereda || null,
});

const buildTransportItem = (receipt, service = {}) => {
  const total = toMoney(receipt.totalAmount);
  const net = toMoney(receipt.netAmount);
  const vat = toMoney(receipt.vatAmount);
  const description =
    service.serviceDescription ||
    [service.originPlace, service.destinationPlace].filter(Boolean).join(" to ") ||
    "Transport service";
  const qty = service.quantity ? Number(service.quantity) : 1;
  const unit = service.unit || "trip";
  const unitPrice = toMoney(net / (qty || 1));
  const vatRate = Number(receipt.vatRate || 0);
  const taxCode = vatRate > 0 ? `VAT${vatRate}` : "VAT0";
  return {
    Discount: 0,
    ExciseTaxValue: 0,
    HarmonizationCode: null,
    NatureOfSupplies: "services",
    ItemCode: "TRANSPORT",
    ProductDescription: description,
    PreTaxValue: net,
    Quantity: qty,
    LineNumber: 1,
    TaxAmount: vat,
    TaxCode: taxCode,
    TotalLineAmount: total,
    Unit: unit,
    UnitPrice: unitPrice,
  };
};

const buildRegisterInvoicePayload = ({ receipt, company, taxProfile, counters }) => {
  const customer = receipt.customerSnapshot || {};
  const service = receipt.serviceSnapshot || {};
  const issuer = receipt.issuerSnapshot || {};
  const item = buildTransportItem(receipt, service);
  const documentNumber = String(
    counters?.documentNumber || receipt.companyJobId || receipt.jobReciteId,
  );
  const invoiceCounter = Number(
    counters?.invoiceCounter || receipt.companyJobId || 1,
  );

  const payload = {
    BuyerDetails: buildBuyerDetails(customer),
    DocumentDetails: {
      DocumentNumber: documentNumber,
      Date: formatEimsDate(receipt.jobCompletedAt || receipt.createdAt),
      Type: "INV",
    },
    ItemList: [item],
    PaymentDetails: {
      Mode: "CASH",
      PaymentTerm: "IMMIDIATE",
    },
    ReferenceDetails: {
      PreviousIrn: counters?.previousIrn || service.previousIrn || null,
      RelatedDocument: null,
    },
    SellerDetails: buildSellerDetails(issuer, taxProfile),
    SourceSystem: {
      CashierName: "SYSTEM",
      InvoiceCounter: invoiceCounter,
      SalesPersonName: "SYSTEM",
      SystemNumber: config.systemNumber,
      SystemType: config.systemType,
    },
    TransactionType: "B2B",
    ValueDetails: {
      Discount: null,
      ExciseValue: 0,
      IncomeWithholdValue: 0,
      TaxValue: toMoney(receipt.vatAmount),
      TotalValue: toMoney(receipt.totalAmount),
      TransactionWithholdValue: 0,
      InvoiceCurrency: receipt.currency || "ETB",
    },
    Version: config.apiVersion || "1",
  };

  // V2 expects Taxes[] per item in spec; keep both for compatibility.
  if (String(config.apiVersion) === "2") {
    payload.ItemList = payload.ItemList.map((it) => ({
      ...it,
      Taxes: [{ TaxCode: it.TaxCode, Amount: it.TaxAmount }],
    }));
  }

  // Safety: B2C requires buyer TIN/VAT null per draft, but our receipts are company-issued B2B.
  void company;
  return payload;
};

const buildSalesReceiptPayload = ({ receipt, invoiceIrn }) => {
  const issuer = receipt.issuerSnapshot || {};
  return {
    ReceiptNumber: receipt.receiptNumber,
    ReceiptType: "Sales Receipts",
    Reason: "Payment for completed transport service",
    ReceiptDate: formatEimsDate(receipt.issuedAt || receipt.createdAt),
    ReceiptCounter: String(receipt.companyJobId || receipt.jobReciteId),
    ManualReceiptNumber: receipt.receiptNumber,
    SourceSystemType: config.systemType,
    SourceSystemNumber: config.systemNumber,
    ReceiptCurrency: receipt.currency || "ETB",
    ExchangeRate: null,
    CollectedAmount: toMoney(receipt.totalAmount),
    SellerTIN: issuer.issuerTin || config.tin,
    Invoices: [
      {
        InvoiceIRN: invoiceIrn,
        PaymentCoverage: "FULL",
        InvoicePaidAmount: toMoney(receipt.totalAmount),
        DiscountAmount: null,
        RemainingAmount: null,
        TotalAmount: toMoney(receipt.totalAmount),
      },
    ],
    TransactionDetails: {
      ModeOfPayment: "CASH",
      ChequeNumber: null,
      CPONumber: null,
      DocumentNumber: null,
      CollectorName: "SYSTEM",
      PaymentServiceProvider: "Company",
      OtherPaymentServiceProviderName: null,
      AccountNumber: null,
      TransactionNumber: receipt.jobReciteUniqueId,
    },
  };
};

module.exports = {
  formatEimsDate,
  eimsPath,
  buildRegisterInvoicePayload,
  buildSalesReceiptPayload,
};
