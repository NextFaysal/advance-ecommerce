-- Audit F6: deleting a webhook endpoint must NOT cascade-delete its
-- delivery history (the delivery log is audit evidence). The FK now
-- RESTRICTs the delete — an endpoint with deliveries cannot be
-- removed until its deliveries are dealt with explicitly.

-- DropForeignKey
ALTER TABLE "WebhookDelivery" DROP CONSTRAINT "WebhookDelivery_endpointId_fkey";

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "WebhookEndpoint"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
