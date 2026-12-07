-- Audit F6: indexes for the geo cascade lookups (address cascade
-- filters on exactly these FK columns) and per-customer review
-- lookups, matching the indexing standard of the rest of the schema.

-- CreateIndex
CREATE INDEX "District_divisionId_idx" ON "District"("divisionId");

-- CreateIndex
CREATE INDEX "Upazila_districtId_idx" ON "Upazila"("districtId");

-- CreateIndex
CREATE INDEX "Union_upazilaId_idx" ON "Union"("upazilaId");

-- CreateIndex
CREATE INDEX "Review_customerId_idx" ON "Review"("customerId");
