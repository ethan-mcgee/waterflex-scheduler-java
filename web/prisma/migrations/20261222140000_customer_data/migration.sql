-- What WaterFlex knows about an account beyond its address: billing, invoices, deliveries, services, transactions,
-- equipment, prices, deposits and custom fields, and the products a dealership sells. The portal only shows these; the
-- rows come from scripts/import-customer-data.ts (source WATERFLEX_IMPORT) or the Omaha demo (source DEMO).
--
-- Every row names its client and its account together, so no row can belong to one client and another's account. A
-- value WaterFlex did not give is null. "customer_data_import" says which kinds a client has imported, which is how a
-- page tells "not imported yet" from "this customer has none".

CREATE UNIQUE INDEX "account_clientId_id_key" ON "account"("clientId", "id");

CREATE TABLE "customer_data_import" (
  "clientId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "rowCount" INTEGER NOT NULL,
  "importedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "customer_data_import_pkey" PRIMARY KEY ("clientId", "kind"),
  CONSTRAINT "customer_data_import_kind" CHECK ("kind" IN ('products', 'billing', 'balances', 'invoices', 'invoice-lines', 'documents', 'deliveries', 'delivery-lines', 'services', 'service-stops', 'transactions', 'equipment', 'prices', 'price-breaks', 'deposits', 'custom-fields')),
  CONSTRAINT "customer_data_import_rows" CHECK ("rowCount" >= 0)
);
ALTER TABLE "customer_data_import" ADD CONSTRAINT "customer_data_import_clientId_fkey"
  FOREIGN KEY ("clientId") REFERENCES "client"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "product" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "unitPrice" NUMERIC(12,4),
  "taxable" BOOLEAN,
  "active" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "product_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "product_clientId_source_externalId_key" ON "product"("clientId", "source", "externalId");
ALTER TABLE "product" ADD CONSTRAINT "product_clientId_fkey"
  FOREIGN KEY ("clientId") REFERENCES "client"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "account_billing" (
  "clientId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "billingCode" TEXT,
  "billBy" TEXT,
  "statementType" TEXT,
  "terms" TEXT,
  "billingCycle" TEXT,
  "statementMessage" TEXT,
  "poNumber" TEXT,
  "autopayMethod" TEXT,
  "sendStatementsTo" TEXT,
  "processingOption" TEXT,
  "status" TEXT,
  "customerType" TEXT,
  "standbyReason" TEXT,
  "terminationReason" TEXT,
  "creditStatus" TEXT,
  "creditWarning" TEXT,
  "mapOptimization" TEXT,
  "lateChargeCode" TEXT,
  "taxIdLastFour" TEXT,
  "stateTaxCode" TEXT,
  "localTaxCode" TEXT,
  "otherTaxCode" TEXT,
  "deliveryInstructions" TEXT,
  "noticeLetter" TEXT,
  "noticePeriod" TEXT,
  "payByInvoice" BOOLEAN,
  "mailInvoices" BOOLEAN,
  "receiveInserts" BOOLEAN,
  "includeRouteInvoices" BOOLEAN,
  "groupBilling" BOOLEAN,
  "marketing" BOOLEAN,
  "sendDelinquentNotices" BOOLEAN,
  "signatureRequired" BOOLEAN,
  "financeCharge" BOOLEAN,
  "paperStatementFee" BOOLEAN,
  "fuelSurcharge" BOOLEAN,
  "discountInvoices" BOOLEAN,
  "taxExempt" BOOLEAN,
  "lastPaymentDate" DATE,
  "startDate" DATE,
  "reinstateDate" DATE,
  "terminationDate" DATE,
  "noticeDate" DATE,
  "autopayLimit" NUMERIC(12,2),
  "lastPaymentAmount" NUMERIC(12,2),
  "creditLimit" NUMERIC(12,2),
  "noticeBalance" NUMERIC(12,2),
  "delinquentBalance" NUMERIC(12,2),
  "financeChargeRate" NUMERIC(6,3),
  "discountRate" NUMERIC(6,3),
  CONSTRAINT "account_billing_tax_id" CHECK ("taxIdLastFour" IS NULL OR length("taxIdLastFour") <= 4),
  CONSTRAINT "account_billing_pkey" PRIMARY KEY ("accountId")
);
ALTER TABLE "account_billing" ADD CONSTRAINT "account_billing_clientId_accountId_fkey"
  FOREIGN KEY ("clientId", "accountId") REFERENCES "account"("clientId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE UNIQUE INDEX "account_billing_clientId_accountId_key" ON "account_billing"("clientId", "accountId");

CREATE TABLE "invoice" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "invoiceDate" DATE NOT NULL,
  "total" NUMERIC(12,2) NOT NULL,
  "openAmount" NUMERIC(12,2),
  "subtotal" NUMERIC(12,2),
  "netDeposit" NUMERIC(12,2),
  "freight" NUMERIC(12,2),
  "discount" NUMERIC(12,2),
  "tax" NUMERIC(12,2),
  "terms" TEXT,
  "shipVia" TEXT,
  "poNumber" TEXT,
  "soNumber" TEXT,
  "shipDate" DATE,
  CONSTRAINT "invoice_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "invoice_clientId_source_externalId_key" ON "invoice"("clientId", "source", "externalId");
CREATE INDEX "invoice_account" ON "invoice"("accountId", "invoiceDate");
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_clientId_accountId_fkey"
  FOREIGN KEY ("clientId", "accountId") REFERENCES "account"("clientId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "account_document" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "documentDate" DATE NOT NULL,
  CONSTRAINT "account_document_type" CHECK ("type" IN ('STATEMENT', 'DOCUMENT')),
  CONSTRAINT "account_document_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "account_document_clientId_source_externalId_key" ON "account_document"("clientId", "source", "externalId");
CREATE INDEX "account_document_account" ON "account_document"("accountId", "documentDate");
ALTER TABLE "account_document" ADD CONSTRAINT "account_document_clientId_accountId_fkey"
  FOREIGN KEY ("clientId", "accountId") REFERENCES "account"("clientId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "delivery" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "deliveryDate" DATE NOT NULL,
  "poNumber" TEXT,
  "truck" TEXT,
  "route" TEXT,
  "stop" TEXT,
  "instructions" TEXT,
  "message" TEXT,
  "invoiceNumber" TEXT,
  "total" NUMERIC(12,2),
  CONSTRAINT "delivery_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "delivery_clientId_source_externalId_key" ON "delivery"("clientId", "source", "externalId");
CREATE INDEX "delivery_account" ON "delivery"("accountId", "deliveryDate");
ALTER TABLE "delivery" ADD CONSTRAINT "delivery_clientId_accountId_fkey"
  FOREIGN KEY ("clientId", "accountId") REFERENCES "account"("clientId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "account_service" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "code" TEXT,
  "description" TEXT,
  "salesperson" TEXT,
  "poNumber" TEXT,
  "terminationReason" TEXT,
  "standbyReason" TEXT,
  "transactionCode" TEXT,
  "locationNumber" TEXT,
  "location" TEXT,
  "cycleType" TEXT,
  "frequency" TEXT,
  "annualBilling" TEXT,
  "loanNumber" TEXT,
  "employee" TEXT,
  "startDate" DATE,
  "terminationDate" DATE,
  "reinstateDate" DATE,
  "nextDate" DATE,
  "nextAnnualDate" DATE,
  "rateChangeDate" DATE,
  "loanDate" DATE,
  "firstPaymentDate" DATE,
  "nextPaymentDate" DATE,
  "tickets" BOOLEAN,
  "remainingTerms" INTEGER,
  "originalTerms" INTEGER,
  "standbyUnits" NUMERIC(12,2),
  "standardQuantity" NUMERIC(12,2),
  "rate" NUMERIC(12,4),
  "previousRate" NUMERIC(12,4),
  "standbyTotal" NUMERIC(12,2),
  "standbyTax" NUMERIC(12,2),
  "discount" NUMERIC(12,2),
  "equipmentDeposit" NUMERIC(12,2),
  "crateDeposit" NUMERIC(12,2),
  "paymentAmount" NUMERIC(12,2),
  "remainingBalance" NUMERIC(12,2),
  "saleAmount" NUMERIC(12,2),
  "downPayment" NUMERIC(12,2),
  "amountFinanced" NUMERIC(12,2),
  "interestToDate" NUMERIC(12,2),
  "interestThisYear" NUMERIC(12,2),
  "interestRate" NUMERIC(6,3),
  CONSTRAINT "account_service_type" CHECK ("type" IN ('DELIVERY', 'RENTAL', 'CONTRACT', 'DELIVERY_RENTAL')),
  CONSTRAINT "account_service_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "account_service_clientId_source_externalId_key" ON "account_service"("clientId", "source", "externalId");
CREATE INDEX "account_service_account" ON "account_service"("accountId");
ALTER TABLE "account_service" ADD CONSTRAINT "account_service_clientId_accountId_fkey"
  FOREIGN KEY ("clientId", "accountId") REFERENCES "account"("clientId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "account_transaction" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "transactionDate" DATE NOT NULL,
  "description" TEXT NOT NULL,
  "total" NUMERIC(12,2) NOT NULL,
  "invoiceNumber" TEXT,
  "reference" TEXT,
  "billed" BOOLEAN,
  "statementDate" DATE,
  "quantity" NUMERIC(12,2),
  "returned" NUMERIC(12,2),
  "unitPrice" NUMERIC(12,4),
  "tax" NUMERIC(12,2),
  CONSTRAINT "account_transaction_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "account_transaction_clientId_source_externalId_key" ON "account_transaction"("clientId", "source", "externalId");
CREATE INDEX "account_transaction_account" ON "account_transaction"("accountId", "transactionDate");
ALTER TABLE "account_transaction" ADD CONSTRAINT "account_transaction_clientId_accountId_fkey"
  FOREIGN KEY ("clientId", "accountId") REFERENCES "account"("clientId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "equipment" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "serialNumber" TEXT,
  "owner" TEXT,
  "serviceNumber" TEXT,
  "condition" TEXT,
  "location" TEXT,
  "vendorInvoiceNumber" TEXT,
  "installedDate" DATE,
  "warrantyDate" DATE,
  "extendedWarrantyDate" DATE,
  CONSTRAINT "equipment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "equipment_clientId_source_externalId_key" ON "equipment"("clientId", "source", "externalId");
CREATE INDEX "equipment_account" ON "equipment"("accountId");
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_clientId_accountId_fkey"
  FOREIGN KEY ("clientId", "accountId") REFERENCES "account"("clientId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "account_price" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "reason" TEXT,
  "breakType" TEXT,
  "deposit" NUMERIC(12,4),
  "unitPrice" NUMERIC(12,4),
  CONSTRAINT "account_price_break_type" CHECK ("breakType" IS NULL OR "breakType" IN ('CUMULATIVE', 'INCREMENTAL')),
  CONSTRAINT "account_price_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "account_price_clientId_source_externalId_key" ON "account_price"("clientId", "source", "externalId");
CREATE INDEX "account_price_account" ON "account_price"("accountId");
ALTER TABLE "account_price" ADD CONSTRAINT "account_price_clientId_accountId_fkey"
  FOREIGN KEY ("clientId", "accountId") REFERENCES "account"("clientId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "account_deposit" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "quantity" NUMERIC(12,2),
  "amount" NUMERIC(12,2),
  CONSTRAINT "account_deposit_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "account_deposit_clientId_source_externalId_key" ON "account_deposit"("clientId", "source", "externalId");
CREATE INDEX "account_deposit_account" ON "account_deposit"("accountId");
ALTER TABLE "account_deposit" ADD CONSTRAINT "account_deposit_clientId_accountId_fkey"
  FOREIGN KEY ("clientId", "accountId") REFERENCES "account"("clientId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "account_custom_field" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "value" TEXT,
  "showOnWorkOrder" BOOLEAN,
  CONSTRAINT "account_custom_field_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "account_custom_field_accountId_externalId_key" ON "account_custom_field"("accountId", "externalId");
ALTER TABLE "account_custom_field" ADD CONSTRAINT "account_custom_field_clientId_accountId_fkey"
  FOREIGN KEY ("clientId", "accountId") REFERENCES "account"("clientId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "account_balance" (
  "clientId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "amount" NUMERIC(12,2) NOT NULL,
  "days0" NUMERIC(12,2),
  "days31" NUMERIC(12,2),
  "days61" NUMERIC(12,2),
  "days91" NUMERIC(12,2),
  "days121" NUMERIC(12,2),
  "days151" NUMERIC(12,2),
  CONSTRAINT "account_balance_period" CHECK ("period" IN ('LAST_STATEMENT', 'CURRENT_TRANSACTIONS', 'CURRENT_BALANCE')),
  CONSTRAINT "account_balance_pkey" PRIMARY KEY ("accountId", "period")
);
ALTER TABLE "account_balance" ADD CONSTRAINT "account_balance_clientId_accountId_fkey"
  FOREIGN KEY ("clientId", "accountId") REFERENCES "account"("clientId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "invoice_line" (
  "invoiceId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "description" TEXT NOT NULL,
  "shipped" NUMERIC(12,2),
  "returned" NUMERIC(12,2),
  "unitPrice" NUMERIC(12,4),
  "extendedPrice" NUMERIC(12,2),
  "tax" NUMERIC(12,2),
  "total" NUMERIC(12,2),
  CONSTRAINT "invoice_line_position" CHECK ("position" > 0),
  CONSTRAINT "invoice_line_pkey" PRIMARY KEY ("invoiceId", "position")
);
ALTER TABLE "invoice_line" ADD CONSTRAINT "invoice_line_invoiceId_fkey"
  FOREIGN KEY ("invoiceId") REFERENCES "invoice"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "delivery_line" (
  "deliveryId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "description" TEXT NOT NULL,
  "quantity" NUMERIC(12,2),
  "returned" NUMERIC(12,2),
  "unitPrice" NUMERIC(12,4),
  "extendedPrice" NUMERIC(12,2),
  "tax" NUMERIC(12,2),
  "total" NUMERIC(12,2),
  CONSTRAINT "delivery_line_position" CHECK ("position" > 0),
  CONSTRAINT "delivery_line_pkey" PRIMARY KEY ("deliveryId", "position")
);
ALTER TABLE "delivery_line" ADD CONSTRAINT "delivery_line_deliveryId_fkey"
  FOREIGN KEY ("deliveryId") REFERENCES "delivery"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "account_service_stop" (
  "serviceId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "route" TEXT,
  "truck" TEXT,
  "stop" TEXT,
  CONSTRAINT "account_service_stop_position" CHECK ("position" > 0),
  CONSTRAINT "account_service_stop_pkey" PRIMARY KEY ("serviceId", "position")
);
ALTER TABLE "account_service_stop" ADD CONSTRAINT "account_service_stop_serviceId_fkey"
  FOREIGN KEY ("serviceId") REFERENCES "account_service"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "account_price_break" (
  "priceId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "atLeast" NUMERIC(12,2) NOT NULL,
  "upTo" NUMERIC(12,2),
  "price" NUMERIC(12,4) NOT NULL,
  CONSTRAINT "account_price_break_position" CHECK ("position" > 0),
  CONSTRAINT "account_price_break_pkey" PRIMARY KEY ("priceId", "position")
);
ALTER TABLE "account_price_break" ADD CONSTRAINT "account_price_break_priceId_fkey"
  FOREIGN KEY ("priceId") REFERENCES "account_price"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- Open customer pages follow all of these on the topic "customers" (see 20261222120000_portal_live_version).
CREATE CONSTRAINT TRIGGER customer_data_import_portal_changed AFTER INSERT OR UPDATE OR DELETE ON customer_data_import
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'clientId');
CREATE CONSTRAINT TRIGGER product_portal_changed AFTER INSERT OR UPDATE OR DELETE ON product
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'clientId');
CREATE CONSTRAINT TRIGGER account_billing_portal_changed AFTER INSERT OR UPDATE OR DELETE ON account_billing
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'clientId');
CREATE CONSTRAINT TRIGGER invoice_portal_changed AFTER INSERT OR UPDATE OR DELETE ON invoice
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'clientId');
CREATE CONSTRAINT TRIGGER account_document_portal_changed AFTER INSERT OR UPDATE OR DELETE ON account_document
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'clientId');
CREATE CONSTRAINT TRIGGER delivery_portal_changed AFTER INSERT OR UPDATE OR DELETE ON delivery
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'clientId');
CREATE CONSTRAINT TRIGGER account_service_portal_changed AFTER INSERT OR UPDATE OR DELETE ON account_service
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'clientId');
CREATE CONSTRAINT TRIGGER account_transaction_portal_changed AFTER INSERT OR UPDATE OR DELETE ON account_transaction
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'clientId');
CREATE CONSTRAINT TRIGGER equipment_portal_changed AFTER INSERT OR UPDATE OR DELETE ON equipment
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'clientId');
CREATE CONSTRAINT TRIGGER account_price_portal_changed AFTER INSERT OR UPDATE OR DELETE ON account_price
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'clientId');
CREATE CONSTRAINT TRIGGER account_deposit_portal_changed AFTER INSERT OR UPDATE OR DELETE ON account_deposit
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'clientId');
CREATE CONSTRAINT TRIGGER account_custom_field_portal_changed AFTER INSERT OR UPDATE OR DELETE ON account_custom_field
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'clientId');
CREATE CONSTRAINT TRIGGER account_balance_portal_changed AFTER INSERT OR UPDATE OR DELETE ON account_balance
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'clientId');
CREATE CONSTRAINT TRIGGER invoice_line_portal_changed AFTER INSERT OR UPDATE OR DELETE ON invoice_line
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'invoiceId', 'SELECT "clientId" FROM {s}.invoice WHERE id = $1');
CREATE CONSTRAINT TRIGGER delivery_line_portal_changed AFTER INSERT OR UPDATE OR DELETE ON delivery_line
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'deliveryId', 'SELECT "clientId" FROM {s}.delivery WHERE id = $1');
CREATE CONSTRAINT TRIGGER account_service_stop_portal_changed AFTER INSERT OR UPDATE OR DELETE ON account_service_stop
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'serviceId', 'SELECT "clientId" FROM {s}.account_service WHERE id = $1');
CREATE CONSTRAINT TRIGGER account_price_break_portal_changed AFTER INSERT OR UPDATE OR DELETE ON account_price_break
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'priceId', 'SELECT "clientId" FROM {s}.account_price WHERE id = $1');
